// Keys added after M5 (spec m3-m4-core-prep and later): [panes], [modal] hint_chars, [sites."<host>"]
// and the rest. Every key is valid in every file (#1379).
import { describe, test, expect } from "vitest";
import * as fc from "fast-check";
import { parseConfig } from "../src/config/config.ts";
import { DEFAULT_CONFIG, formatDefaultsToml } from "../src/config/defaults.ts";
import { DEFAULT_HINT_CHARS } from "../src/page/hints.ts";
import { PANES_MAX_DEFAULT, PANES_MAX_LIMIT } from "../src/panes/panes.ts";
import { MAX_SPLITS_DEFAULT } from "../src/panes/splits.ts";

import type { ResolvedConfig } from "../src/config/config.ts";

const toml = (...lines: string[]) => lines.join("\n") + "\n";
// A config.toml whose first line is a comment, so errors are on the lines they always were.
const cfg = (...lines: string[]) => toml("# config.toml", ...lines);

function ok(text: string) {
  const r = parseConfig(text);
  expect(r.errors).toEqual([]);
  return r.config as ResolvedConfig;
}

function errors(text: string) {
  const r = parseConfig(text);
  expect(r.config).toBeNull();
  return r.errors.map((e) => ({
    line: e.line,
    path: e.path,
    message: e.message,
    ...(e.suggestion ? { suggestion: e.suggestion } : {}),
  }));
}

describe("the newer keys", () => {
  test("a schema-1 file still loads, with the newer sections at their defaults", () => {
    const r = parseConfig(toml("schema = 1", "[modal]", "timeout_ms = 500"));
    expect(r.errors).toEqual([]);
    expect(r.config).toMatchObject({
      panes: { max: PANES_MAX_DEFAULT },
      hintChars: DEFAULT_HINT_CHARS,
      sites: [],
    });
  });

  test("defaults: panes.max 8, hint_chars the home row, no sites", () => {
    expect(PANES_MAX_DEFAULT).toBe(8);
    expect(DEFAULT_CONFIG.panes).toEqual({
      max: 8,
      layout: "dwindle",
      main_size: 60,
      new_tab: "alone",
      max_splits: 9,
    });
    const text = formatDefaultsToml();
    expect(text).toMatch(
      /^\[panes\]\nmax = 8(?: +#.*)?\n(#.*\n|max_splits = .*\n)*layout = "dwindle"(?: +#.*)?\n(#.*\n)*main_size = 60(?: +#.*)?\n(#.*\n)*new_tab = "alone"(?: +#.*)?$/m,
    );
    expect(text).toMatch(/^hint_chars = "asdfghjkl"(?: +#.*)?$/m);
    expect(text).toMatch(/^# \[sites\."docs\.google\.com"\]$/m);
    expect(parseConfig(text).errors).toEqual([]);
  });
});

describe("[panes] max", () => {
  test.each([[1], [4], [7], [PANES_MAX_LIMIT]])("max = %i is accepted", (max) => {
    expect(ok(cfg("[panes]", `max = ${max}`)).panes).toEqual({
      max,
      layout: "dwindle",
      mainSize: 0.6,
      maxSplits: MAX_SPLITS_DEFAULT,
      newTab: "alone",
    });
  });

  test.each([
    ["0", "must be an integer between 1 and 16"],
    ["17", "must be an integer between 1 and 16"],
    ["-4", "must be an integer between 1 and 16"],
    ["4.0", "expected an integer, got a float"],
    ['"4"', "expected an integer, got a string"],
  ])("max = %s is an error at its line", (v, message) => {
    expect(errors(cfg("", "[panes]", `max = ${v}`))).toEqual([
      { line: 4, path: "panes.max", message },
    ]);
  });

  test("an unknown key suggests max; panes must be a table", () => {
    expect(errors(cfg("[panes]", "maks = 4"))).toEqual([
      { line: 3, path: "panes.maks", message: 'unknown key "maks"', suggestion: "max" },
    ]);
    expect(errors(cfg("panes = 4"))).toEqual([
      { line: 2, path: "panes", message: "expected a table, got an integer" },
    ]);
  });

  test("property: any integer max is accepted iff it is within 1..16", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: -100, max: 100 }), (max) => {
        const r = parseConfig(cfg("[panes]", `max = ${max}`));
        expect(r.config !== null).toBe(max >= 1 && max <= PANES_MAX_LIMIT);
        if (r.config) expect(r.config.panes.max).toBe(max);
      }),
    );
  });
});

// docs/specs/multiple-splits.md decision 7.
describe("[panes] max_splits", () => {
  test("defaults to 9", () => {
    expect(ok(cfg("")).panes.maxSplits).toBe(MAX_SPLITS_DEFAULT);
    expect(MAX_SPLITS_DEFAULT).toBe(9);
  });

  test.each([[1], [4], [9]])("max_splits = %i is accepted", (n) => {
    expect(ok(cfg("[panes]", `max_splits = ${n}`)).panes.maxSplits).toBe(n);
  });

  test.each([
    ["0", "must be an integer between 1 and 9"],
    ["10", "must be an integer between 1 and 9"],
    ["-1", "must be an integer between 1 and 9"],
    ["2.0", "expected an integer, got a float"],
    ['"3"', "expected an integer, got a string"],
  ])("max_splits = %s is an error at its line", (v, message) => {
    expect(errors(cfg("", "[panes]", `max_splits = ${v}`))).toEqual([
      { line: 4, path: "panes.max_splits", message },
    ]);
  });

  test("a near miss suggests max_splits", () => {
    expect(errors(cfg("[panes]", "max_split = 3"))).toEqual([
      {
        line: 3,
        path: "panes.max_split",
        message: 'unknown key "max_split"',
        suggestion: "max_splits",
      },
    ]);
  });
});

// docs/specs/new-tab-in-split.md
describe("[panes] new_tab", () => {
  test('defaults to "alone"', () => {
    expect(ok(cfg("")).panes.newTab).toBe("alone");
  });

  test.each([["alone"], ["pane"]])('new_tab = "%s" is accepted', (v) => {
    expect(ok(cfg("[panes]", `new_tab = "${v}"`)).panes.newTab).toBe(v);
  });

  test("an unknown value is an error at its line with the nearest name", () => {
    expect(errors(cfg("", "[panes]", 'new_tab = "panes"'))).toEqual([
      { line: 4, path: "panes.new_tab", message: 'must be "alone" or "pane"', suggestion: "pane" },
    ]);
    expect(errors(cfg("[panes]", "new_tab = true"))).toEqual([
      { line: 3, path: "panes.new_tab", message: "expected a string, got a boolean" },
    ]);
  });

  test("a near miss suggests new_tab", () => {
    expect(errors(cfg("[panes]", 'newtab = "pane"'))).toEqual([
      { line: 3, path: "panes.newtab", message: 'unknown key "newtab"', suggestion: "new_tab" },
    ]);
  });
});

// docs/specs/tiling-layouts.md
describe("[panes] layout and main_size", () => {
  test("defaults: dwindle, 60 %", () => {
    expect(ok(cfg("")).panes).toEqual({
      max: 8,
      layout: "dwindle",
      mainSize: 0.6,
      maxSplits: 9,
      newTab: "alone",
    });
  });

  test.each([["dwindle"], ["manual"]])('layout = "%s" is accepted', (layout) => {
    expect(ok(cfg("[panes]", `layout = "${layout}"`)).panes.layout).toBe(layout);
  });

  test("an unknown layout is an error with the nearest name", () => {
    expect(errors(cfg("[panes]", 'layout = "dwindel"'))).toEqual([
      {
        line: 3,
        path: "panes.layout",
        message: 'must be "dwindle" or "manual"',
        suggestion: "dwindle",
      },
    ]);
    expect(errors(cfg("[panes]", "layout = 1"))).toEqual([
      { line: 3, path: "panes.layout", message: "expected a string, got an integer" },
    ]);
  });

  test.each([[20], [55], [80]])("main_size = %i is that percent", (pct) => {
    expect(ok(cfg("[panes]", `main_size = ${pct}`)).panes.mainSize).toBeCloseTo(pct / 100, 9);
  });

  test.each([
    ["19", "must be an integer between 20 and 80 (percent)"],
    ["81", "must be an integer between 20 and 80 (percent)"],
    ["0.6", "expected an integer, got a float"],
    ['"60%"', "expected an integer, got a string"],
  ])("main_size = %s is an error", (v, message) => {
    expect(errors(cfg("[panes]", `main_size = ${v}`))).toEqual([
      { line: 3, path: "panes.main_size", message },
    ]);
  });

  test("an unknown key suggests the nearest of max, layout, main_size", () => {
    expect(errors(cfg("[panes]", "mainsize = 60"))).toEqual([
      {
        line: 3,
        path: "panes.mainsize",
        message: 'unknown key "mainsize"',
        suggestion: "main_size",
      },
    ]);
  });
});

// docs/specs/hint-text-filter.md, behaviour 1 and decision 16
describe("[modal] hint_filter", () => {
  test('defaults to "label"', () => {
    expect(ok(cfg("")).hintFilter).toBe("label");
  });

  test.each([["label"], ["text"]])(
    'hint_filter = "%s" is accepted; the keymap ignores the key',
    (v) => {
      const r = parseConfig(cfg("[modal]", `hint_filter = "${v}"`));
      expect(r.errors).toEqual([]);
      expect(r.config?.hintFilter).toBe(v);
      expect(r.keymap).not.toBeNull();
    },
  );

  test("any other string is an error with the nearest value", () => {
    expect(errors(cfg("[modal]", 'hint_filter = "txt"'))).toEqual([
      {
        line: 3,
        path: "modal.hint_filter",
        message: 'must be "label" or "text"',
        suggestion: "text",
      },
    ]);
  });

  test("a value that is not a string is a type error", () => {
    expect(errors(cfg("[modal]", "hint_filter = 1"))[0]).toMatchObject({
      path: "modal.hint_filter",
      message: "expected a string, got an integer",
    });
  });

  test("defaults.toml shows the key with its default", () => {
    expect(formatDefaultsToml()).toMatch(/^hint_filter = "label"(?: +#.*)?$/m);
  });
});

describe("[modal] hint_chars", () => {
  test("a valid charset is resolved; the keymap ignores the key", () => {
    const r = parseConfig(
      cfg("[modal]", 'hint_chars = "jfkdls"', "[modal.normal]", '"j" = "scroll.down"'),
    );
    expect(r.errors).toEqual([]);
    expect(r.config?.hintChars).toBe("jfkdls");
    expect(r.keymap).not.toBeNull();
  });

  test.each([['"aa"'], ['"a"'], ['"ABC"'], ['"a b"'], ['""']])(
    "hint_chars = %s is an error",
    (v) => {
      expect(errors(cfg("[modal]", `hint_chars = ${v}`))).toEqual([
        {
          line: 3,
          path: "modal.hint_chars",
          message: "must be at least 2 distinct characters, none uppercase or whitespace",
        },
      ]);
    },
  );

  test("a non-string hint_chars is a type error", () => {
    expect(errors(cfg("[modal]", "hint_chars = 5"))[0]).toMatchObject({
      path: "modal.hint_chars",
      message: "expected a string, got an integer",
    });
  });

  test("an unknown [modal] key now also suggests hint_chars", () => {
    expect(errors(cfg("[modal]", 'hint_char = "asdf"'))[0]).toMatchObject({
      path: "modal.hint_char",
      suggestion: "hint_chars",
    });
  });
});

describe('[sites."<host>"]', () => {
  test("rules are resolved in file order, insert defaulting to auto", () => {
    const config = ok(
      cfg(
        '[sites."docs.google.com"]',
        'insert = "always"',
        '[sites."Example.COM."]',
        '[sites."10.0.0.1"]',
        'insert = "never"',
        '[sites."[::1]"]',
        'insert = "auto"',
        "[sites.localhost]",
        'insert = "never"',
      ),
    );
    expect(config.sites).toEqual([
      { match: "docs.google.com", insert: "always", sleep: true },
      { match: "Example.COM.", insert: "auto", sleep: true },
      { match: "10.0.0.1", insert: "never", sleep: true },
      { match: "[::1]", insert: "auto", sleep: true },
      { match: "localhost", insert: "never", sleep: true },
    ]);
  });

  test.each([
    ["https://docs.google.com/document", "docs.google.com"],
    ["*.example.com", "example.com"],
    ["example.com:8080", "example.com"],
    ["exa mple.com", undefined],
    ["", undefined],
    ["-bad-.com", undefined],
  ])("site %j is not a hostname", (host, suggestion) => {
    expect(errors(cfg(`[sites.${JSON.stringify(host)}]`, 'insert = "never"'))).toEqual([
      {
        line: 2,
        path: `sites.${JSON.stringify(host)}`,
        message: 'must be a hostname like "docs.google.com", without scheme, port, path or *',
        ...(suggestion ? { suggestion } : {}),
      },
    ]);
  });

  test("insert must be auto, never or always; unknown keys suggest insert", () => {
    expect(errors(cfg('[sites."a.com"]', 'insert = "allways"', "insrt = 1"))).toEqual([
      {
        line: 3,
        path: 'sites."a.com".insert',
        message: 'must be "auto", "never" or "always"',
        suggestion: "always",
      },
      {
        line: 4,
        path: 'sites."a.com".insrt',
        message: 'unknown key "insrt"',
        suggestion: "insert",
      },
    ]);
    expect(errors(cfg('[sites."a.com"]', "insert = true"))[0]?.message).toBe(
      "expected a string, got a boolean",
    );
  });

  test("the same host twice (case and a trailing dot ignored) is an error on the second", () => {
    expect(errors(cfg('[sites."a.com"]', '[sites."A.com."]'))).toEqual([
      { line: 3, path: 'sites."A.com."', message: 'same host as "a.com"' },
    ]);
  });

  test("a site must be a table", () => {
    expect(errors(cfg("[sites]", '"a.com" = "always"'))).toEqual([
      { line: 3, path: 'sites."a.com"', message: "expected a table, got a string" },
    ]);
  });
});

describe("the newer keys need no schema line", () => {
  test.each([
    [["schema = 1", "[panes]", "max = 2"]],
    [["[panes]", "max = 2"]],
    [["schema = 1", '[sites."a.com"]']],
    [["schema = 1", "[modal]", 'hint_chars = "asdf"']],
  ])("%j loads", (lines) => {
    expect(parseConfig(toml(...lines)).errors).toEqual([]);
  });
});

// docs/specs/key-handling-batch.md § 1 and § 2.
describe("[firefox] disable and enable", () => {
  // docs/specs/firefox-keys.md decisions 9 and 10: Firefox's own shortcuts are off by default.
  test('the default is disable = "all" and enables none', () => {
    expect(ok(cfg()).firefox).toEqual({ disable: "all", enable: [] });
    const text = formatDefaultsToml();
    expect(text).toMatch(/^\[firefox\]\ndisable = "all"(?: +#.*)?\nenable = \[\](?: +#.*)?$/m);
    expect(ok(text).firefox).toEqual({ disable: "all", enable: [] });
  });

  test('"all" and a list with enable are resolved, chords canonical', () => {
    expect(ok(cfg("[firefox]", 'disable = "all"', 'enable = ["ctrl+T", "alt+1"]')).firefox).toEqual(
      {
        disable: "all",
        enable: ["ctrl+shift+t", "alt+1"],
      },
    );
    expect(ok(cfg("[firefox]", 'disable = ["control+w", "ctrl+U", "F5"]')).firefox).toEqual({
      disable: ["ctrl+w", "ctrl+shift+u", "f5"],
      enable: [],
    });
    expect(ok(cfg("[firefox]", "disable = []")).firefox).toEqual({ disable: [], enable: [] });
  });

  // Decision 9: an inventory chord without ctrl, alt or meta (Firefox's stop) can be enabled.
  test('enable = ["esc", "shift+esc"] is valid', () => {
    expect(ok(cfg("[firefox]", 'enable = ["esc", "shift+esc"]')).firefox.enable).toEqual([
      "esc",
      "shift+esc",
    ]);
  });

  test("an enabled chord the user binds is an error at the enable line", () => {
    expect(
      errors(cfg("[keys]", 'new_tab = ["ctrl+t"]', "[firefox]", 'enable = ["ctrl+t"]')),
    ).toEqual([
      {
        line: 5,
        path: "firefox.enable[0]",
        message: "ctrl+t is bound to new_tab in [keys]; unbind it or drop it here",
      },
    ]);
  });

  test.each([
    ['disable = "none"', "firefox.disable", 'must be "all" or a list of keys like "ctrl+w"'],
    ["disable = 3", "firefox.disable", 'must be "all" or a list of keys like "ctrl+w"'],
    ['disable = ["ctrl+ww"]', "firefox.disable[0]", 'unknown key "ww" in "ctrl+ww"'],
    [
      'enable = ["w"]',
      "firefox.enable[0]",
      "Firefox's shortcuts have ctrl, alt or meta, are function keys, or are esc or shift+esc",
    ],
    ["enable = [1]", "firefox.enable[0]", "expected a key string, got an integer"],
    ['enable = "all"', "firefox.enable", "expected a list of key strings, got a string"],
  ])("%s is an error", (line, path, message) => {
    expect(errors(cfg("[firefox]", line))).toEqual([{ line: 3, path, message }]);
  });

  test("an unknown key in [firefox] suggests one", () => {
    expect(errors(cfg("[firefox]", "disabel = []"))).toEqual([
      { line: 3, path: "firefox.disabel", message: 'unknown key "disabel"', suggestion: "disable" },
    ]);
  });

  test("[firefox] is valid in a schema-1 file too", () => {
    expect(parseConfig(toml("schema = 1", "[firefox]", "disable = []")).errors).toEqual([]);
  });
});

describe("[modal] insert_editing", () => {
  test("is on by default and can be turned off; the keymap ignores it", () => {
    expect(ok(cfg()).insertEditing).toBe(true);
    expect(formatDefaultsToml()).toMatch(/^insert_editing = true(?: +#.*)?$/m);
    const r = parseConfig(cfg("[modal]", "insert_editing = false"));
    expect(r.errors).toEqual([]);
    expect(r.config?.insertEditing).toBe(false);
    expect(r.keymap).not.toBeNull();
  });

  test("must be a boolean, and is valid in a schema-1 file too", () => {
    expect(errors(cfg("[modal]", 'insert_editing = "yes"'))).toEqual([
      { line: 3, path: "modal.insert_editing", message: "expected a boolean, got a string" },
    ]);
    expect(parseConfig(toml("schema = 1", "[modal]", "insert_editing = false")).errors).toEqual([]);
  });
});

// docs/specs/bookmarks.md, decision 2.
describe("[bookmarks] root", () => {
  test('defaults to "workspace"', () => {
    expect(ok(cfg()).bookmarks).toEqual({
      root: "workspace",
      bookmarklets: "none",
      writeBack: "all",
    });
    expect(DEFAULT_CONFIG.bookmarks).toEqual({
      root: "workspace",
      bookmarklets: "none",
      write_back: "all",
    });
    expect(formatDefaultsToml()).toMatch(/^\[bookmarks\]\n(#.*\n)*root = "workspace"(?: +#.*)?$/m);
  });

  test.each([["workspace"], ["toolbar"], ["all"]])('root = "%s" is accepted', (root) => {
    expect(ok(cfg("[bookmarks]", `root = "${root}"`)).bookmarks.root).toBe(root);
  });

  test("an unknown root is an error, with the nearest name when one is close", () => {
    expect(errors(cfg("[bookmarks]", 'root = "menu"'))).toEqual([
      { line: 3, path: "bookmarks.root", message: 'must be "workspace", "toolbar" or "all"' },
    ]);
    expect(errors(cfg("[bookmarks]", 'root = "tolbar"'))).toEqual([
      {
        line: 3,
        path: "bookmarks.root",
        message: 'must be "workspace", "toolbar" or "all"',
        suggestion: "toolbar",
      },
    ]);
    expect(errors(cfg("[bookmarks]", "root = true"))).toEqual([
      { line: 3, path: "bookmarks.root", message: "expected a string, got a boolean" },
    ]);
  });

  test("an unknown key suggests root; the section is a table, valid in any file", () => {
    expect(errors(cfg("[bookmarks]", 'roots = "all"'))).toEqual([
      { line: 3, path: "bookmarks.roots", message: 'unknown key "roots"', suggestion: "root" },
    ]);
    expect(errors(cfg("bookmarks = 1"))).toEqual([
      { line: 2, path: "bookmarks", message: "expected a table, got an integer" },
    ]);
    expect(parseConfig(toml("schema = 1", "[bookmarks]", 'root = "all"')).errors).toEqual([]);
  });
});

// docs/specs/side-panel-counts.md, decision 6.
describe("[panel] numbers", () => {
  test('defaults to "absolute"', () => {
    expect(ok(cfg()).panel).toEqual({ numbers: "absolute" });
    expect(DEFAULT_CONFIG.panel).toEqual({ numbers: "absolute" });
    expect(formatDefaultsToml()).toMatch(/^\[panel\]\n(#.*\n)*numbers = "absolute"(?: +#.*)?$/m);
  });

  test.each([["absolute"], ["relative"], ["hybrid"]])('numbers = "%s" is accepted', (n) => {
    expect(ok(cfg("[panel]", `numbers = "${n}"`)).panel.numbers).toBe(n);
  });

  test("an unknown value is an error, with the nearest name when one is close", () => {
    expect(errors(cfg("[panel]", 'numbers = "relativ"'))).toEqual([
      {
        line: 3,
        path: "panel.numbers",
        message: 'must be "absolute", "relative" or "hybrid"',
        suggestion: "relative",
      },
    ]);
    expect(errors(cfg("[panel]", "numbers = 1"))).toEqual([
      { line: 3, path: "panel.numbers", message: "expected a string, got an integer" },
    ]);
    expect(errors(cfg("[panel]", 'number = "hybrid"'))).toEqual([
      { line: 3, path: "panel.number", message: 'unknown key "number"', suggestion: "numbers" },
    ]);
  });
});

// The built-in palette by name: vimma (vimma.dev's colours, dark and light), the only one.
const MUST_BE_VIMMA =
  'must be "vimma"; for other colours, use source = "omarchy" or [theme.colors]';

describe("[theme] name", () => {
  test('defaults to "vimma"', () => {
    expect(ok(cfg()).theme.name).toBe("vimma");
    expect(DEFAULT_CONFIG.theme?.name).toBe("vimma");
    expect(formatDefaultsToml()).toMatch(
      /^\[theme\]\nsource = "omarchy"(?: +#.*)?\nname = "vimma"(?: +#.*)?$/m,
    );
  });

  test('name = "vimma" is accepted', () => {
    expect(ok(cfg("[theme]", 'name = "vimma"')).theme.name).toBe("vimma");
  });

  test("an unknown name is an error, with the nearest name when one is close", () => {
    expect(errors(cfg("[theme]", 'name = "gruvbox"'))).toEqual([
      { line: 3, path: "theme.name", message: MUST_BE_VIMMA },
    ]);
    expect(errors(cfg("[theme]", 'name = "vima"'))).toEqual([
      { line: 3, path: "theme.name", message: MUST_BE_VIMMA, suggestion: "vimma" },
    ]);
    expect(errors(cfg("[theme]", "name = 1"))).toEqual([
      { line: 3, path: "theme.name", message: "expected a string, got an integer" },
    ]);
  });

  // #1383: the built-in Tokyo Night palette is gone. A file that still names it applies, with
  // vimma's palette and a warning that names the choices, rather than being refused whole.
  test('the removed "tokyo-night" falls back to "vimma" with a warning; the file applies', () => {
    const r = parseConfig(cfg("[theme]", 'source = "file"', 'name = "tokyo-night"'));
    expect(r.errors).toEqual([]);
    expect(r.config?.theme.name).toBe("vimma");
    expect(r.config?.theme.source).toBe("file");
    expect(r.warnings).toEqual([
      {
        line: 4,
        path: "theme.name",
        message:
          '"tokyo-night" was removed: the built-in palette is "vimma" (dark and light), ' +
          'used instead; for Omarchy\'s colours, use source = "omarchy"',
      },
    ]);
  });

  test("is valid in a schema-1 file too, as the rest of [theme] is", () => {
    expect(parseConfig(toml("schema = 1", "[theme]", 'name = "vimma"')).errors).toEqual([]);
    expect(ok(toml("schema = 1", "[theme]", 'source = "file"')).theme.name).toBe("vimma");
  });
});

// docs/specs/theme-appearance.md, B: the built-in palette dark, light or as the system is.
describe("[theme] appearance", () => {
  test("left out, it stays out: :theme's pref decides", () => {
    expect(ok(cfg()).theme.appearance).toBeUndefined();
    expect(DEFAULT_CONFIG.theme?.appearance).toBeUndefined();
  });

  test.each([["system"], ["dark"], ["light"]])('appearance = "%s" is accepted', (v) => {
    expect(ok(cfg("[theme]", `appearance = "${v}"`)).theme.appearance).toBe(v);
  });

  test("an unknown value suggests the nearest; a non-string is a type error", () => {
    expect(errors(cfg("[theme]", 'appearance = "ligt"'))).toEqual([
      {
        line: 3,
        path: "theme.appearance",
        message: 'must be "system", "dark" or "light"',
        suggestion: "light",
      },
    ]);
    expect(errors(cfg("[theme]", "appearance = 1"))).toEqual([
      { line: 3, path: "theme.appearance", message: "expected a string, got an integer" },
    ]);
  });

  test("is valid in a schema-1 file too", () => {
    expect(parseConfig(toml("schema = 1", "[theme]", 'appearance = "dark"')).errors).toEqual([]);
  });

  test("defaults.toml documents it as a comment, so the file does not pin it", () => {
    expect(formatDefaultsToml()).toMatch(/^# appearance = "system"(?: +#.*)?$/m);
    expect(formatDefaultsToml()).not.toMatch(/^appearance =/m);
    expect(ok(formatDefaultsToml()).theme.appearance).toBeUndefined();
  });
});

// docs/specs/private-swap.md, decision 1.
describe("[private] placement", () => {
  test('defaults to "swap"', () => {
    expect(ok(cfg()).private).toEqual({ placement: "swap" });
    expect(DEFAULT_CONFIG.private).toEqual({ placement: "swap" });
    expect(formatDefaultsToml()).toMatch(/^\[private\]\n(#.*\n)*placement = "swap"(?: +#.*)?$/m);
  });

  test.each([["swap"], ["window"]])('placement = "%s" is accepted', (placement) => {
    expect(ok(cfg("[private]", `placement = "${placement}"`)).private.placement).toBe(placement);
  });

  test("an unknown placement is an error, with the nearest name when one is close", () => {
    expect(errors(cfg("[private]", 'placement = "tab"'))).toEqual([
      { line: 3, path: "private.placement", message: 'must be "swap" or "window"' },
    ]);
    expect(errors(cfg("[private]", 'placement = "windows"'))).toEqual([
      {
        line: 3,
        path: "private.placement",
        message: 'must be "swap" or "window"',
        suggestion: "window",
      },
    ]);
    expect(errors(cfg("[private]", "placement = false"))).toEqual([
      { line: 3, path: "private.placement", message: "expected a string, got a boolean" },
    ]);
  });

  test("an unknown key suggests placement; the section is a table, valid in any file", () => {
    expect(errors(cfg("[private]", 'placment = "window"'))).toEqual([
      {
        line: 3,
        path: "private.placment",
        message: 'unknown key "placment"',
        suggestion: "placement",
      },
    ]);
    expect(errors(cfg("private = 1"))).toEqual([
      { line: 2, path: "private", message: "expected a table, got an integer" },
    ]);
    expect(parseConfig(toml("schema = 1", "[private]", 'placement = "window"')).errors).toEqual([]);
  });
});

// docs/specs/toolbar-toggle.md, decision 3: [ui] toolbar, a schema-2 table.
describe("[ui] toolbar", () => {
  test('defaults to "hidden" (decision 3, changed 19 Nov 2026)', () => {
    expect(ok(cfg()).ui).toEqual({
      toolbar: "hidden",
      toolbarSet: false,
      bookmarksToolbar: null,
      pdfOutline: "shown",
      tabline: "auto",
      tablineWidth: 14,
      tablineMouse: false,
      noticeMs: 1500,
      urlbarPosition: "top",
    });
    expect(DEFAULT_CONFIG.ui).toEqual({
      toolbar: "hidden",
      pdf_outline: "shown",
      tabline: "auto",
      tabline_width: 14,
      tabline_mouse: false,
      notice_ms: 1500,
      urlbar_position: "top",
    });
    expect(formatDefaultsToml()).toMatch(/^\[ui\]\n(#.*\n)*toolbar = "hidden"(?: +#.*)?$/m);
  });

  test.each([["shown"], ["hidden"]])('toolbar = "%s" is accepted', (toolbar) => {
    expect(ok(cfg("[ui]", `toolbar = "${toolbar}"`)).ui.toolbar).toBe(toolbar);
    // bookmarks-toolbar-hidden decision 8 (issue #1399): set, even to the default, is a choice.
    expect(ok(cfg("[ui]", `toolbar = "${toolbar}"`)).ui.toolbarSet).toBe(true);
  });

  test("any other value is an error, with the nearest one when it is close", () => {
    expect(errors(cfg("[ui]", 'toolbar = "off"'))).toEqual([
      { line: 3, path: "ui.toolbar", message: 'must be "shown" or "hidden"' },
    ]);
    expect(errors(cfg("[ui]", 'toolbar = "hiden"'))).toEqual([
      { line: 3, path: "ui.toolbar", message: 'must be "shown" or "hidden"', suggestion: "hidden" },
    ]);
    expect(errors(cfg("[ui]", "toolbar = false"))).toEqual([
      { line: 3, path: "ui.toolbar", message: "expected a string, got a boolean" },
    ]);
  });

  test("a near miss is an error, another unknown key a warning; [ui] is a table", () => {
    expect(errors(cfg("[ui]", 'tolbar = "hidden"'))).toEqual([
      { line: 3, path: "ui.tolbar", message: 'unknown key "tolbar"', suggestion: "toolbar" },
    ]);
    expect(parseConfig(cfg("[ui]", "tabstrip = true")).warnings).toEqual([
      { line: 3, path: "ui.tabstrip", message: 'unknown key "tabstrip"; skipped' },
    ]);
    expect(errors(cfg("ui = 1"))).toEqual([
      { line: 2, path: "ui", message: "expected a table, got an integer" },
    ]);
    expect(parseConfig(toml("schema = 1", "[ui]", 'toolbar = "hidden"')).errors).toEqual([]);
  });
});

// docs/specs/pdf-mode.md decision 19: [ui] pdf_outline, Vimma's outline beside a PDF that has one.
describe("[ui] pdf_outline", () => {
  test('defaults to "shown", written in the template', () => {
    expect(ok(cfg()).ui.pdfOutline).toBe("shown");
    expect(formatDefaultsToml()).toMatch(
      /^\[ui\]\n(#.*\n|\w+ = .*\n)*pdf_outline = "shown"(?: +#.*)?$/m,
    );
  });

  test.each([["shown"], ["hidden"]])('pdf_outline = "%s" is accepted', (v) => {
    expect(ok(cfg("[ui]", `pdf_outline = "${v}"`)).ui.pdfOutline).toBe(v);
  });

  test("any other value is an error, with the nearest one when it is close", () => {
    expect(errors(cfg("[ui]", 'pdf_outline = "hiden"'))).toEqual([
      {
        line: 3,
        path: "ui.pdf_outline",
        message: 'must be "shown" or "hidden"',
        suggestion: "hidden",
      },
    ]);
    expect(errors(cfg("[ui]", "pdf_outline = false"))).toEqual([
      { line: 3, path: "ui.pdf_outline", message: "expected a string, got a boolean" },
    ]);
  });
});

// docs/specs/bookmarks-toolbar-hidden.md, decision 3: [ui] bookmarks_toolbar, unset by default.
describe("[ui] bookmarks_toolbar", () => {
  test("left out, the config has none: Firefox's pref decides; the template only comments it", () => {
    expect(ok(cfg()).ui.bookmarksToolbar).toBeNull();
    expect(DEFAULT_CONFIG.ui).not.toHaveProperty("bookmarks_toolbar");
    expect(formatDefaultsToml()).toMatch(/^# bookmarks_toolbar = "shown"(?: +#.*)?$/m);
    expect(formatDefaultsToml()).not.toMatch(/^bookmarks_toolbar/m);
  });

  test.each([["shown"], ["hidden"], ["newtab"]])('bookmarks_toolbar = "%s" is accepted', (v) => {
    expect(ok(cfg("[ui]", `bookmarks_toolbar = "${v}"`)).ui).toEqual({
      toolbar: "hidden",
      toolbarSet: false,
      bookmarksToolbar: v,
      pdfOutline: "shown",
      tabline: "auto",
      tablineWidth: 14,
      tablineMouse: false,
      noticeMs: 1500,
      urlbarPosition: "top",
    });
  });

  test("Firefox's own words and other values are errors, with the Vimma word when one fits", () => {
    const message = 'must be "shown", "hidden" or "newtab"';
    const at = { line: 3, path: "ui.bookmarks_toolbar", message };
    expect(errors(cfg("[ui]", 'bookmarks_toolbar = "always"'))).toEqual([
      { ...at, suggestion: "shown" },
    ]);
    expect(errors(cfg("[ui]", 'bookmarks_toolbar = "never"'))).toEqual([
      { ...at, suggestion: "hidden" },
    ]);
    expect(errors(cfg("[ui]", 'bookmarks_toolbar = "hiden"'))).toEqual([
      { ...at, suggestion: "hidden" },
    ]);
    expect(errors(cfg("[ui]", 'bookmarks_toolbar = "blue"'))).toEqual([at]);
    expect(errors(cfg("[ui]", "bookmarks_toolbar = true"))).toEqual([
      { line: 3, path: "ui.bookmarks_toolbar", message: "expected a string, got a boolean" },
    ]);
  });

  test("a near miss of the key name suggests it; a schema-1 file may have [ui]", () => {
    expect(errors(cfg("[ui]", 'bookmark_toolbar = "shown"'))).toEqual([
      {
        line: 3,
        path: "ui.bookmark_toolbar",
        message: 'unknown key "bookmark_toolbar"',
        suggestion: "bookmarks_toolbar",
      },
    ]);
    expect(parseConfig(toml("schema = 1", "[ui]", 'bookmarks_toolbar = "shown"')).errors).toEqual(
      [],
    );
  });
});

// docs/specs/vimma-mcp.md, decision 26: [mcp], a schema-2 table; config wins over :mcp on|off.
describe("[mcp]", () => {
  // docs/specs/mcp-session-grants.md S1: grant_minutes 0, a grant for the whole connection.
  test("defaults: workspace agent, 50 s, grants for the connection or at most 480 min, 200,000 characters, notify", () => {
    expect(ok(cfg()).mcp).toEqual({
      workspace: "agent",
      askTimeout: 50,
      grantMinutes: 0,
      grantMaxMinutes: 480,
      maxReadChars: 200000,
      notify: true,
      downloadDir: "<downloads>/vimma-agent",
      downloadMaxMb: 200,
      clamavMaxAgeDays: 7,
      openPerMinute: 15,
      loadPerMinute: 60,
      maxTabs: 6,
      ask: "start",
      apiPerMinute: 120,
      apiPropose: "ask",
      saveMaxChars: 500000,
      recordMaxMinutes: 30,
      recordMaxRequests: 1000,
      recordedReadsPerDay: 1000,
      recordedWritesPerDay: 200,
      sites: [],
    });
    expect(ok(toml()).mcp.workspace).toBe("agent");
    expect(DEFAULT_CONFIG.mcp).toEqual({
      workspace: "agent",
      ask_timeout: 50,
      grant_minutes: 0,
      grant_max_minutes: 480,
      max_read_chars: 200000,
      notify: true,
      download_dir: "<downloads>/vimma-agent",
      download_max_mb: 200,
      clamav_max_age_days: 7,
      open_per_minute: 15,
      load_per_minute: 60,
      max_tabs: 6,
      // docs/specs/agent-one-question.md decision 9.
      ask: "start",
      // docs/specs/agent-apis.md decision 17 and behaviour 22.
      api_per_minute: 120,
      api_propose: "ask",
      save_max_chars: 500000,
      // docs/specs/recorded-apis.md behaviour 34.
      record_max_minutes: 30,
      record_max_requests: 1000,
      recorded_reads_per_day: 1000,
      recorded_writes_per_day: 200,
      // docs/specs/agent-browser-parity.md P24.
      sites: [],
    });
    const text = formatDefaultsToml();
    expect(text).toMatch(
      /^\[mcp\]\n# enabled = false(?: +#.*)?\nworkspace = "agent"(?: +#.*)?\nask_timeout = 50(?: +#.*)?$/m,
    );
    expect(text).toMatch(
      /^grant_minutes = 0(?: +#.*)?\ngrant_max_minutes = 480(?: +#.*)?\nmax_read_chars = 200000(?: +#.*)?\nnotify = true(?: +#.*)?$/m,
    );
    expect(text).toMatch(
      /^download_dir = "<downloads>\/vimma-agent"(?: +#.*)?\ndownload_max_mb = 200(?: +#.*)?$/m,
    );
    expect(text).toMatch(
      /^clamav_max_age_days = 7(?: +#.*)?\nopen_per_minute = 15(?: +#.*)?\nload_per_minute = 60(?: +#.*)?$/m,
    );
    expect(text).toMatch(/^api_per_minute = 120(?: +#.*)?\napi_propose = "ask"(?: +#.*)?$/m);
  });

  test("every key as written; enabled only when the file sets it", () => {
    const mcp = ok(
      cfg(
        "[mcp]",
        "enabled = true",
        'workspace = "bots"',
        "ask_timeout = 10",
        "grant_minutes = 1440",
        "grant_max_minutes = 1440",
        "max_read_chars = 1000",
        "notify = false",
        'download_dir = "/srv/agent-files"',
        "download_max_mb = 4096",
        "clamav_max_age_days = 90",
        "open_per_minute = 600",
        "load_per_minute = 1",
        "max_tabs = 30",
        'ask = "sends"',
        "api_per_minute = 5",
        'api_propose = "off"',
        "save_max_chars = 5000000",
        "record_max_minutes = 120",
        "record_max_requests = 10",
        "recorded_reads_per_day = 5000",
        "recorded_writes_per_day = 0",
        'sites = ["shop.example"]',
      ),
    ).mcp;
    expect(mcp).toEqual({
      enabled: true,
      workspace: "bots",
      askTimeout: 10,
      grantMinutes: 1440,
      grantMaxMinutes: 1440,
      maxReadChars: 1000,
      notify: false,
      downloadDir: "/srv/agent-files",
      downloadMaxMb: 4096,
      clamavMaxAgeDays: 90,
      openPerMinute: 600,
      loadPerMinute: 1,
      maxTabs: 30,
      ask: "sends",
      apiPerMinute: 5,
      apiPropose: "off",
      saveMaxChars: 5000000,
      recordMaxMinutes: 120,
      recordMaxRequests: 10,
      recordedReadsPerDay: 5000,
      recordedWritesPerDay: 0,
      sites: ["shop.example"],
    });
    expect(ok(cfg("[mcp]", "enabled = false")).mcp.enabled).toBe(false);
    expect("enabled" in ok(cfg("[mcp]", "notify = true")).mcp).toBe(false);
  });

  test("each bound is an error that says the range", () => {
    const at = (line: string) => errors(cfg("[mcp]", line))[0];
    expect(at("ask_timeout = 5")).toEqual({
      line: 3,
      path: "mcp.ask_timeout",
      message: "must be an integer between 10 and 300 (seconds)",
    });
    expect(at("ask_timeout = 301")?.message).toBe(
      "must be an integer between 10 and 300 (seconds)",
    );
    expect(at("grant_max_minutes = 0")?.message).toBe(
      "must be an integer between 1 and 1440 (minutes)",
    );
    expect(at("grant_max_minutes = 1441")?.path).toBe("mcp.grant_max_minutes");
    expect(at("grant_minutes = -1")?.message).toBe(
      "must be an integer between 0 and grant_max_minutes (480)",
    );
    expect(ok(cfg("[mcp]", "grant_minutes = 0")).mcp.grantMinutes).toBe(0);
    expect(at("max_read_chars = 999")?.message).toBe("must be an integer between 1000 and 500000");
    expect(at("max_read_chars = 500001")?.path).toBe("mcp.max_read_chars");
    expect(at('ask_timeout = "50"')?.message).toBe("expected an integer, got a string");
    expect(at("notify = 1")?.message).toBe("expected a boolean, got an integer");
    expect(at('enabled = "yes"')?.message).toBe("expected a boolean, got a string");
  });

  test("grant_minutes above grant_max_minutes is an error", () => {
    expect(errors(cfg("[mcp]", "grant_minutes = 60", "grant_max_minutes = 30"))).toEqual([
      {
        line: 3,
        path: "mcp.grant_minutes",
        message: "must be an integer between 0 and grant_max_minutes (30)",
      },
    ]);
    expect(errors(cfg("[mcp]", "grant_minutes = 500"))[0]?.message).toBe(
      "must be an integer between 0 and grant_max_minutes (480)",
    );
  });

  // Decision 31 b, f (sub-PR 2c): the quarantine folder and the size cap.
  test("download_dir is ~ or absolute, never home, / or the Downloads folder itself", () => {
    const at = (line: string) => errors(cfg("[mcp]", line))[0];
    expect(ok(cfg("[mcp]", 'download_dir = "~/agent-files"')).mcp.downloadDir).toBe(
      "~/agent-files",
    );
    expect(at('download_dir = "agent-files"')).toEqual({
      line: 3,
      path: "mcp.download_dir",
      message: "must start with ~/, / or <downloads>/",
    });
    // #1984: `<downloads>` names the system's downloads folder; never that folder itself.
    expect(ok(cfg("[mcp]", 'download_dir = "<downloads>/agent"')).mcp.downloadDir).toBe(
      "<downloads>/agent",
    );
    for (const dir of ["<downloads>", "<downloads>/", "<downloads>/./"]) {
      expect(at(`download_dir = "${dir}"`)?.message, dir).toBe(
        "must not be the Downloads folder itself",
      );
    }
    expect(at('download_dir = "<downloads>/.hidden"')?.message).toBe(
      "must not be in a hidden folder (.hidden)",
    );
    expect(at('download_dir = "<downloads>x/q"')?.message).toBe(
      "must start with ~/, / or <downloads>/",
    );
    for (const dir of ["~", "~/", "/", "/./", "~/Downloads", "~/./Downloads/", "$HOME/Downloads"]) {
      expect(at(`download_dir = "${dir}"`)?.message, dir).toMatch(
        /^must not (be your home folder|be \/|be the Downloads folder itself|start with \$)/,
      );
    }
    expect(at('download_dir = "~/a/../b"')?.message).toBe("must not contain ..");
    expect(at('download_dir = "~/a\\u0007b"')?.message).toBe("must not contain control characters");
    expect(at("download_dir = 3")?.message).toBe("expected a string, got an integer");
  });

  // No hidden folder of home, nothing anyone can write (security.md M12).
  test("download_dir is never in a hidden folder of home or in /tmp, /var/tmp, /dev/shm", () => {
    const at = (line: string) => errors(cfg("[mcp]", line))[0]?.message;
    expect(at('download_dir = "~/.local/bin"')).toBe("must not be in a hidden folder (.local)");
    expect(at('download_dir = "~/a/.cache"')).toBe("must not be in a hidden folder (.cache)");
    for (const dir of ["/tmp/q", "/var/tmp", "/dev/shm/x", "/tmp"]) {
      expect(at(`download_dir = "${dir}"`), dir).toBe("must not be in /tmp, /var/tmp or /dev/shm");
    }
    expect(ok(cfg("[mcp]", 'download_dir = "~/agent.files"')).mcp.downloadDir).toBe(
      "~/agent.files",
    );
  });

  test("download_max_mb is 1 to 4096", () => {
    const at = (line: string) => errors(cfg("[mcp]", line))[0];
    expect(ok(cfg("[mcp]", "download_max_mb = 1")).mcp.downloadMaxMb).toBe(1);
    expect(at("download_max_mb = 0")).toEqual({
      line: 3,
      path: "mcp.download_max_mb",
      message: "must be an integer between 1 and 4096 (MB)",
    });
    expect(at("download_max_mb = 4097")?.path).toBe("mcp.download_max_mb");
    expect(at('download_max_mb = "200"')?.message).toBe("expected an integer, got a string");
  });

  test("clamav_max_age_days is 1 to 90, 7 by default", () => {
    const at = (line: string) => errors(cfg("[mcp]", line))[0];
    expect(ok(cfg("[mcp]", "notify = true")).mcp.clamavMaxAgeDays).toBe(7);
    expect(ok(cfg("[mcp]", "clamav_max_age_days = 1")).mcp.clamavMaxAgeDays).toBe(1);
    expect(at("clamav_max_age_days = 0")).toEqual({
      line: 3,
      path: "mcp.clamav_max_age_days",
      message: "must be an integer between 1 and 90 (days)",
    });
    expect(at("clamav_max_age_days = 91")?.path).toBe("mcp.clamav_max_age_days");
    expect(at('clamav_max_age_days = "7"')?.message).toBe("expected an integer, got a string");
  });

  test('workspace follows the workspace-name rules and is never "private"', () => {
    const at = (line: string) => errors(cfg("[mcp]", line))[0];
    expect(at('workspace = "private"')).toEqual({
      line: 3,
      path: "mcp.workspace",
      message: 'must not be "private", the private workspace\'s name',
    });
    expect(at('workspace = ""')?.message).toBe("must be 1 to 32 characters");
    expect(at(`workspace = "${"x".repeat(33)}"`)?.message).toBe("must be 1 to 32 characters");
    expect(at('workspace = "a\\u0007b"')?.message).toBe("must not contain control characters");
    expect(at("workspace = 3")?.message).toBe("expected a string, got an integer");
  });

  test("a misspelt key suggests the right one; [mcp] needs no schema line", () => {
    expect(errors(cfg("[mcp]", "ask_timout = 50"))).toEqual([
      {
        line: 3,
        path: "mcp.ask_timout",
        message: 'unknown key "ask_timout"',
        suggestion: "ask_timeout",
      },
    ]);
    expect(parseConfig(toml("[mcp]", "enabled = true")).errors).toEqual([]);
    expect(errors(cfg("mcp = true"))).toEqual([
      { line: 2, path: "mcp", message: "expected a table, got a boolean" },
    ]);
  });
});

// docs/specs/urlbar-position.md behaviours 1 and 2, decisions 1, 2 and 14: [ui] urlbar_position.
describe("[ui] urlbar_position", () => {
  test("urlbar_position defaults to top", () => {
    expect(ok(cfg()).ui.urlbarPosition).toBe("top");
    expect(DEFAULT_CONFIG.ui).toMatchObject({ urlbar_position: "top" });
    expect(formatDefaultsToml()).toMatch(
      /^\[ui\]\n(#.*\n|\w+ = .*\n)*urlbar_position = "top"(?: +#.*)?$/m,
    );
  });

  test.each([["top"], ["center"], ["bottom"]])(
    'urlbar_position takes top, center and bottom: "%s"',
    (v) => {
      expect(ok(cfg("[ui]", `urlbar_position = "${v}"`)).ui.urlbarPosition).toBe(v);
    },
  );

  test("an unknown urlbar_position names the closest value", () => {
    const at = {
      line: 3,
      path: "ui.urlbar_position",
      message: 'must be "top", "center" or "bottom"',
    };
    expect(errors(cfg("[ui]", 'urlbar_position = "centre"'))).toEqual([
      { ...at, suggestion: "center" },
    ]);
    expect(errors(cfg("[ui]", 'urlbar_position = "botom"'))).toEqual([
      { ...at, suggestion: "bottom" },
    ]);
    expect(errors(cfg("[ui]", "urlbar_position = 1"))).toEqual([
      { line: 3, path: "ui.urlbar_position", message: "expected a string, got an integer" },
    ]);
  });
});

// docs/specs/tab-line.md decisions 3, 4 and 16: [ui] tabline, [ui] tabline_width, [statusbar] tab.
describe("[ui] tabline", () => {
  // tab-line decision 3 (changed 20 Nov 2026, #1403): "auto" by default.
  test('defaults: tabline "auto", 14 columns a name, the status bar keeps its tab', () => {
    const c = ok(cfg());
    expect(c.ui.tabline).toBe("auto");
    expect(c.ui.tablineWidth).toBe(14);
    expect(c.statusbar).toEqual({ tab: true, progress: "off", show: "always" });
    expect(DEFAULT_CONFIG.ui).toMatchObject({ tabline: "auto", tabline_width: 14 });
    expect(formatDefaultsToml()).toMatch(
      /^\[ui\]\n(#.*\n|\w+ = .*\n)*tabline = "auto"(?: +#.*)?$/m,
    );
    expect(formatDefaultsToml()).toMatch(
      /^\[ui\]\n(#.*\n|\w+ = .*\n)*tabline_width = 14(?: +#.*)?$/m,
    );
    expect(formatDefaultsToml()).toMatch(/^\[statusbar\]\n(#.*\n)*tab = true(?: +#.*)?$/m);
  });

  test.each([["off"], ["always"], ["auto"]])('tabline = "%s" is accepted', (v) => {
    expect(ok(cfg("[ui]", `tabline = "${v}"`)).ui.tabline).toBe(v);
  });

  test("any other value is an error, with the nearest one when it is close", () => {
    expect(errors(cfg("[ui]", 'tabline = "alway"'))).toEqual([
      {
        line: 3,
        path: "ui.tabline",
        message: 'must be "off", "always" or "auto"',
        suggestion: "always",
      },
    ]);
    expect(errors(cfg("[ui]", "tabline = true"))).toEqual([
      { line: 3, path: "ui.tabline", message: "expected a string, got a boolean" },
    ]);
  });

  test("tabline_width is 4 to 60 columns", () => {
    expect(ok(cfg("[ui]", "tabline_width = 4")).ui.tablineWidth).toBe(4);
    expect(ok(cfg("[ui]", "tabline_width = 60")).ui.tablineWidth).toBe(60);
    for (const v of ["3", "61"]) {
      expect(errors(cfg("[ui]", `tabline_width = ${v}`))).toEqual([
        {
          line: 3,
          path: "ui.tabline_width",
          message: 'must be "auto" or an integer between 4 and 60 (columns)',
        },
      ]);
    }
    expect(errors(cfg("[ui]", "tabline_width = true"))).toEqual([
      {
        line: 3,
        path: "ui.tabline_width",
        message: 'expected an integer or "auto", got a boolean',
      },
    ]);
  });

  // Issue #2844: the names share the line's free width.
  test('tabline_width = "auto" is accepted; any other word is an error', () => {
    expect(ok(cfg("[ui]", 'tabline_width = "auto"')).ui.tablineWidth).toBe("auto");
    for (const v of ['"14"', '"full"']) {
      expect(errors(cfg("[ui]", `tabline_width = ${v}`))).toEqual([
        {
          line: 3,
          path: "ui.tabline_width",
          message: 'must be "auto" or an integer between 4 and 60 (columns)',
        },
      ]);
    }
  });

  // docs/specs/tab-line-mouse.md behaviour 1.
  test("[ui] tabline_mouse accepts true and false", () => {
    expect(ok(cfg("[ui]", "tabline_mouse = true")).ui.tablineMouse).toBe(true);
    expect(ok(cfg("[ui]", "tabline_mouse = false")).ui.tablineMouse).toBe(false);
  });

  test.each([
    ['"on"', "a string"],
    ["1", "an integer"],
    ['"true"', "a string"],
  ])("tabline_mouse = %s is an error that expects a boolean", (v, got) => {
    expect(errors(cfg("[ui]", `tabline_mouse = ${v}`))).toEqual([
      { line: 3, path: "ui.tabline_mouse", message: `expected a boolean, got ${got}` },
    ]);
  });

  test("tabline_mouse left out resolves to false", () => {
    expect(ok(cfg()).ui.tablineMouse).toBe(false);
    expect(DEFAULT_CONFIG.ui).toMatchObject({ tabline_mouse: false });
  });

  test("the annotated config has a tabline_mouse line", () => {
    expect(formatDefaultsToml()).toMatch(
      /^\[ui\]\n(#.*\n|\w+ = .*\n)*tabline_mouse = false(?: +#.*)?$/m,
    );
  });

  test("[statusbar] tab is a boolean; an unknown key is an error; valid in any file", () => {
    expect(ok(cfg("[statusbar]", "tab = false")).statusbar).toEqual({
      tab: false,
      progress: "off",
      show: "always",
    });
    expect(errors(cfg("[statusbar]", 'tab = "no"'))).toEqual([
      { line: 3, path: "statusbar.tab", message: "expected a boolean, got a string" },
    ]);
    expect(errors(cfg("[statusbar]", "tabs = false"))).toEqual([
      { line: 3, path: "statusbar.tabs", message: 'unknown key "tabs"', suggestion: "tab" },
    ]);
    expect(parseConfig(toml("schema = 1", "[statusbar]", "tab = false")).errors).toEqual([]);
  });
});
