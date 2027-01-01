/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, test, expect } from "vitest";
import { resolveTabRules, tabColorFor, tabNameFor } from "../src/config/tab-rules.ts";
import { parseConfig } from "../src/config/config.ts";
import { displayLabel, MAX_TAB_LABEL } from "../src/workspaces/tablabels.ts";
import { graphemes } from "../src/text/textwidth.ts";
import { openPanel } from "../src/ui/sidepanel.ts";
import { matchItem, pickerItems } from "../src/ui/picker.ts";
import { closedTabItem } from "../src/ui/tabsearch.ts";
import { statusSegments } from "../src/ui/statusbar.ts";

import type { TabName } from "../src/config/tab-rules.ts";
import type { Workspaces } from "../src/workspaces/workspaces.ts";

// docs/specs/tab-colors.md, behaviours 16 to 24: `prefix`, `suffix` and `label` in
// `[[tab_rules]]` name the tabs they match.

const toml = (...lines: string[]) => lines.join("\n") + "\n";

/** The rules a config.toml gives, as the host builds them. */
function rulesOf(...lines: string[]) {
  const r = parseConfig(toml(...lines));
  expect(r.errors).toEqual([]);
  expect(r.warnings).toEqual([]);
  return resolveTabRules(r.config?.sites ?? [], r.config?.tabRules ?? []);
}

/** The warnings of a file that is applied, as [line, path, message], and its rules. */
function warned(...lines: string[]) {
  const r = parseConfig(toml(...lines));
  expect(r.errors).toEqual([]);
  expect(r.config).not.toBeNull();
  return {
    warnings: r.warnings.map((w) => [w.line, w.path, w.message]),
    rules: r.config?.tabRules,
  };
}

/** What a tab showing `url` with `title` is called under `rules`, without a rename. */
const shown = (url: string, title: string, rules: ReturnType<typeof rulesOf>) =>
  displayLabel({ title, url, name: tabNameFor(url, rules) });

describe("names in [[tab_rules]]", () => {
  test("a rule's prefix and suffix go around the title, and a label replaces it", () => {
    const rules = rulesOf(
      "[[tab_rules]]",
      'domain = "github.com"',
      'prefix = "[GH] "',
      "[[tab_rules]]",
      'domain = "mail.example.com"',
      'suffix = " · mail"',
      'color = "red"',
      "[[tab_rules]]",
      'url = "https://calendar.example.com/"',
      'label = "calendar"',
      "[[tab_rules]]",
      'domain = "docs.example"',
      'prefix = "<"',
      'suffix = ">"',
    );
    expect(shown("https://github.com/pulls", "Pull requests", rules)).toBe("[GH] Pull requests");
    expect(shown("https://mail.example.com/", "Inbox (3)", rules)).toBe("Inbox (3) · mail");
    expect(shown("https://calendar.example.com/week", "Week 52", rules)).toBe("calendar");
    expect(shown("https://docs.example/a", "A", rules)).toBe("<A>");
    // A page no rule names keeps its title.
    expect(shown("https://example.org/", "Example", rules)).toBe("Example");
    expect(tabNameFor("https://example.org/", rules)).toBeNull();
    // A name rule with a colour still colours.
    expect(tabColorFor("https://mail.example.com/", rules)).toBe("red");
    expect(tabColorFor("https://github.com/", rules)).toBeNull();
  });

  test("a prefix goes around the address while the page has no title", () => {
    const rules = rulesOf("[[tab_rules]]", 'domain = "github.com"', 'prefix = "[GH] "');
    expect(shown("https://github.com/x", "", rules)).toBe("[GH] https://github.com/x");
    expect(shown("https://github.com/x", "  ", rules)).toBe("[GH] https://github.com/x");
  });

  test("a rename wins over a rule and is shown without its text", () => {
    const rules = rulesOf(
      "[[tab_rules]]",
      'domain = "github.com"',
      'prefix = "[GH] "',
      "[[tab_rules]]",
      'domain = "example.com"',
      'label = "ex"',
    );
    for (const url of ["https://github.com/", "https://example.com/"]) {
      expect(displayLabel({ label: "mine", title: "T", url, name: tabNameFor(url, rules) })).toBe(
        "mine",
      );
    }
    // Clearing the rename brings the rule's name back.
    const url = "https://github.com/";
    expect(displayLabel({ label: null, title: "T", url, name: tabNameFor(url, rules) })).toBe(
      "[GH] T",
    );
  });

  test("the name comes from the first matching rule that has a name key", () => {
    const rules = rulesOf(
      "[[tab_rules]]",
      'url = "https://github.com/vimma-browser/"',
      'color = "green"',
      "[[tab_rules]]",
      'url = "https://github.com/vimma-browser/vimma/issues"',
      'label = "issues"',
      "[[tab_rules]]",
      'domain = "github.com"',
      'prefix = "[GH] "',
      "[[tab_rules]]",
      'domain = "github.com"',
      'label = "never"',
    );
    const at = (url: string) => shown(url, "Title", rules);
    // The colour-only rule does not hide the later name; the earlier name wins over the later.
    expect(at("https://github.com/vimma-browser/vimma/issues/1")).toBe("issues");
    expect(at("https://github.com/vimma-browser/vimma")).toBe("[GH] Title");
    expect(at("https://github.com/mozilla")).toBe("[GH] Title");
  });

  test("the colour and the name can come from different rules", () => {
    const rules = rulesOf(
      '[sites."example.com"]',
      'tab_color = "red"',
      "[[tab_rules]]",
      'domain = "example.com"',
      'prefix = "ex: "',
      "[[tab_rules]]",
      'url = "https://example.com/work/"',
      'color = "blue"',
    );
    expect(tabColorFor("https://example.com/work/a", rules)).toBe("blue");
    expect(tabColorFor("https://example.com/home", rules)).toBe("red");
    expect(shown("https://example.com/work/a", "A", rules)).toBe("ex: A");
    expect(shown("https://example.com/home", "H", rules)).toBe("ex: H");
  });

  test("a rule's text is cleaned as a rename, and a prefix keeps its last space", () => {
    const { warnings, rules } = warned(
      "[[tab_rules]]",
      'domain = "a.example"',
      'prefix = "  [\\u202EA\\u200B]\\t\\t "',
      "[[tab_rules]]",
      'domain = "b.example"',
      'suffix = " \\n · \\u0007 b  "',
      "[[tab_rules]]",
      'domain = "c.example"',
      'label = "  c   d  "',
    );
    expect(warnings).toEqual([]);
    expect(rules).toEqual([
      {
        index: 1,
        domain: { host: "a.example", sub: false, ip: false },
        prefix: "[A] ",
      },
      { index: 2, domain: { host: "b.example", sub: false, ip: false }, suffix: " · b" },
      { index: 3, domain: { host: "c.example", sub: false, ip: false }, label: "c d" },
    ]);
  });

  test("the joined name is cut at 100 grapheme clusters", () => {
    const tag = "é".normalize("NFD").repeat(30);
    const rules = rulesOf(
      "[[tab_rules]]",
      'domain = "example.com"',
      `prefix = "${tag} "`,
      `suffix = " ${tag}"`,
    );
    const title = "x".repeat(60);
    const name = shown("https://example.com/", title, rules);
    expect(graphemes(name)).toHaveLength(MAX_TAB_LABEL);
    expect(name.startsWith(`${tag} ${title}`)).toBe(true);
    // A short name is not cut.
    expect(shown("https://example.com/", "t", rules)).toBe(`${tag} t ${tag}`);
  });

  test("a rule with label and prefix, an empty label and a rule with nothing to set are errors", () => {
    const long = "y".repeat(MAX_TAB_LABEL + 1);
    const r = warned(
      "[[tab_rules]]",
      'domain = "a.example"',
      'label = "a"',
      'prefix = "b "',
      'color = "red"',
      "[[tab_rules]]",
      'domain = "b.example"',
      'label = " \\u200B "',
      "[[tab_rules]]",
      'domain = "c.example"',
      "[[tab_rules]]",
      'domain = "d.example"',
      `suffix = "${long}"`,
      "[[tab_rules]]",
      'domain = "e.example"',
      "prefix = 3",
      "[[tab_rules]]",
      'domain = "f.example"',
      'lable = "f"',
      "[[tab_rules]]",
      'domain = "g.example"',
      `label = "${"y".repeat(MAX_TAB_LABEL)}"`,
    );
    expect(r.warnings).toEqual([
      [3, "tab_rules[0].label", "use label, or prefix and suffix, not both"],
      [8, "tab_rules[1].label", "empty once cleaned of invisible and control characters"],
      [9, "tab_rules[2]", "a rule needs color, prefix, suffix or label"],
      [13, "tab_rules[3].suffix", `longer than ${MAX_TAB_LABEL} characters`],
      [16, "tab_rules[4].prefix", "expected a string, got an integer"],
      [19, "tab_rules[5].lable", 'unknown key "lable"; skipped'],
    ]);
    // A rule whose name is refused keeps its colour; the others have nothing left to set.
    expect(r.rules).toEqual([
      { index: 1, domain: { host: "a.example", sub: false, ip: false }, color: "red" },
      {
        index: 7,
        domain: { host: "g.example", sub: false, ip: false },
        label: "y".repeat(MAX_TAB_LABEL),
      },
    ]);
  });

  test("braces in a rule's text are drawn as written", () => {
    const rules = rulesOf(
      "[[tab_rules]]",
      'domain = "example.com"',
      'prefix = "{title} "',
      'suffix = " {host}"',
    );
    expect(shown("https://example.com/", "Home", rules)).toBe("{title} Home {host}");
  });

  test("a rule that names nothing leaves no name, and no rules give null", () => {
    const rules = rulesOf("[[tab_rules]]", 'domain = "example.com"', 'color = "red"');
    expect(tabNameFor("https://example.com/", rules)).toBeNull();
    for (const url of ["", "not a url", "about:blank"]) {
      expect(tabNameFor(url, rules), url).toBeNull();
    }
    expect(tabNameFor("https://example.com/", resolveTabRules([], []))).toBeNull();
  });
});

describe("a rule's name in the lists (behaviour 19)", () => {
  const name: TabName = { prefix: "[GH] " };
  const model: Workspaces = {
    active: "w1",
    next: 2,
    workspaces: [
      {
        id: "w1",
        name: "work",
        container: "1",
        tabs: ["t1", "t2"],
        activeTab: "t1",
        panes: null,
      },
    ],
  };
  const info = (id: string) =>
    id === "t1"
      ? { title: "Pull requests", url: "https://github.com/pulls", name }
      : { title: "Mail", url: "https://mail.example.com/" };

  test("a row, a picker item and the status bar's title carry the rule's name", () => {
    expect(openPanel(model, info).rows.map((r) => r.display)).toEqual([
      "[GH] Pull requests",
      "Mail",
    ]);
    const items = pickerItems(model, info, {});
    expect(items.map((i) => i.display)).toEqual(["[GH] Pull requests", "Mail"]);
    // The item keeps the page's own title beside the name.
    expect(items[0]?.title).toBe("Pull requests");
    const segs = statusSegments({
      mode: "normal",
      tab: { index: 1, count: 2, title: "Pull requests", url: "https://github.com/pulls", name },
    });
    expect(segs.find((s) => s.id === "title")?.text).toBe("[GH] Pull requests");
  });

  test("tab search finds a tab by its rule's text, and by the page's title under a label", () => {
    const [named] = pickerItems(model, info, {});
    expect(matchItem(named as NonNullable<typeof named>, "GH")).not.toBeNull();
    // The title's words are highlighted where they are drawn: in the name.
    const pull = matchItem(named as NonNullable<typeof named>, "pull");
    expect(pull?.highlights.display).toEqual([[5, 9]]);
    expect(pull?.highlights.title).toBeUndefined();
    const labelled = pickerItems(
      model,
      (id) => ({ ...info(id), name: { label: "prs" } }),
      {},
    )[0] as NonNullable<ReturnType<typeof pickerItems>[number]>;
    expect(labelled.display).toBe("prs");
    expect(matchItem(labelled, "prs")).not.toBeNull();
    expect(matchItem(labelled, "requests")).not.toBeNull();
  });

  test("a closed tab's item keeps the page's title", () => {
    const item = closedTabItem({
      closedId: 1,
      title: "Pull requests",
      url: "https://github.com/pulls",
      workspaceName: "work",
      closedAt: 1,
      private: false,
    });
    expect(item.display).toBe("Pull requests");
  });

  test("the status bar's address segment is the same with and without a naming rule", () => {
    for (const [toolbarHidden, title] of [
      [false, ""],
      [true, ""],
      [false, "Pull requests"],
      [true, "Pull requests"],
    ] as const) {
      const tab = { index: 1, count: 1, title, url: "https://github.com/pulls" };
      const without = statusSegments({ mode: "normal", tab, toolbarHidden });
      const withName = statusSegments({ mode: "normal", tab: { ...tab, name }, toolbarHidden });
      const address = (segs: typeof without) => segs.filter((s) => s.id !== "title");
      expect(address(withName)).toEqual(address(without));
    }
  });

  test("a label that hides the address leaves the address segment shown", () => {
    const tab = { index: 1, count: 1, title: "", url: "https://github.com/pulls" };
    const segs = statusSegments({ mode: "normal", tab: { ...tab, name: { label: "prs" } } });
    const texts = segs.map((s) => [s.id, s.text]);
    expect(texts).toContainEqual(["title", "prs"]);
    // The address keeps its own segment, as for a titled page without a rule.
    const titled = statusSegments({ mode: "normal", tab: { ...tab, title: "Pulls" } });
    const url = (list: typeof segs) => list.find((s) => s.id === "url")?.text;
    expect(url(titled)).toBeTruthy();
    expect(url(segs)).toBe(url(titled));
    // Without the rule the title is the address, which then stands in for the segment.
    const bare = statusSegments({ mode: "normal", tab });
    expect(url(bare)).toBeUndefined();
    expect(bare.find((s) => s.id === "title")?.text).toBe(tab.url);
  });
});
