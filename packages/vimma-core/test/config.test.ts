import { describe, test, expect } from "vitest";
import {
  formatConfigError,
  mergeWithDefaults,
  parseConfig,
  reloadConfig,
} from "../src/config/config.ts";
import { compileKeymap } from "../src/keys/keymap.ts";
import { TEXT_EXTENSIONS_DEFAULT, formatDefaultsToml } from "../src/config/defaults.ts";
import { MODES } from "../src/keys/modes.ts";

import type { ConfigError } from "../src/config/config.ts";

const toml = (...lines: string[]) => lines.join("\n") + "\n";

function errorsOf(text: string) {
  const r = parseConfig(text);
  expect(r.config).toBeNull();
  expect(r.keymap).toBeNull();
  return r.errors;
}

function oneError(text: string) {
  const errors = errorsOf(text);
  expect(errors).toHaveLength(1);
  return errors[0] as ConfigError;
}

describe("parseConfig: valid input", () => {
  test("the generated defaults.toml parses without errors to the default keymap", () => {
    const r = parseConfig(formatDefaultsToml());
    expect(r.errors).toEqual([]);
    const km = compileKeymap();
    for (const mode of MODES) {
      expect(r.keymap?.sequences(mode)).toEqual(km.sequences(mode));
    }
  });

  test("an empty file is the defaults", () => {
    const r = parseConfig("");
    expect(r.errors).toEqual([]);
    expect(r.config).toEqual(mergeWithDefaults({}));
  });

  test("[keys] overrides reach the keymap and are marked overridden", () => {
    const r = parseConfig(toml("schema = 1", "[keys]", 'new_tab = ["ctrl+alt+c"]'));
    expect(r.errors).toEqual([]);
    expect(r.keymap?.bindingsFor("new_tab")).toContain("ctrl+alt+c");
    expect(r.keymap?.isOverridden("new_tab")).toBe(true);
    expect(r.config?.keys).toEqual({ new_tab: ["ctrl+alt+c"] });
  });

  test("[modal] leader and timeout_ms and a mode table are accepted", () => {
    const r = parseConfig(
      toml("[modal]", 'leader = ","', "timeout_ms = 0", "[modal.normal]", '"J" = "tab.next"'),
    );
    expect(r.errors).toEqual([]);
    expect(r.keymap?.leader.key).toBe(",");
    expect(r.keymap?.timeoutMs).toBe(0);
  });

  test("workspaces keep file order, take defaults, and normalise colour aliases", () => {
    const r = parseConfig(
      toml(
        "[workspaces]",
        'work = { color = "blue", icon = "briefcase", home = "https://intranet.example" }',
        'admin = { autofill = false, color = "turquoise" }',
        "personal = {}",
        '"side project" = { color = "toolbar", home = "about:blank" }',
      ),
    );
    expect(r.errors).toEqual([]);
    expect(r.config?.workspaces).toEqual([
      {
        name: "work",
        color: "blue",
        icon: "briefcase",
        home: "https://intranet.example",
        autofill: true,
      },
      { name: "admin", color: "cyan", icon: "circle", autofill: false },
      { name: "personal", color: "gray", icon: "circle", autofill: true },
      { name: "side project", color: "gray", icon: "circle", home: "about:blank", autofill: true },
    ]);
  });

  test("workspaces keep file order even with number-like names", () => {
    const r = parseConfig(
      toml("[workspaces]", "work = {}", "2 = {}", '"1" = {}', "[workspaces.10]", "[workspaces.b]"),
    );
    expect(r.errors).toEqual([]);
    expect(r.config?.workspaces.map((w) => w.name)).toEqual(["work", "2", "1", "10", "b"]);
  });

  test("[theme] values and [theme.colors] are normalised", () => {
    const r = parseConfig(
      toml(
        "[theme]",
        'source = "file"',
        'font = "CaskaydiaMono Nerd Font"',
        "[theme.colors]",
        'accent = "#ABC"',
        'mode = "light"',
        'split_9 = "#F80"',
        'logo_text = "#8A8A8A"',
        'hint_background = "#1E3A8A"',
        'hint_text = "#FFF"',
        'hint_typed = "#FF0000"',
      ),
    );
    expect(r.errors).toEqual([]);
    expect(r.config?.theme).toEqual({
      source: "file",
      name: "vimma",
      font: "CaskaydiaMono Nerd Font",
      fontSize: 13,
      colors: {
        accent: "#aabbcc",
        mode: "light",
        split_9: "#ff8800",
        logo_text: "#8a8a8a",
        hint_background: "#1e3a8a",
        hint_text: "#ffffff",
        hint_typed: "#ff0000",
      },
    });
  });

  test("the plan's example config block is valid", () => {
    const r = parseConfig(
      toml(
        "[keys]",
        'prefix = "ctrl+b"',
        'new_tab = ["prefix+c", "ctrl+alt+c"]',
        'split_vertical = ["prefix+v"]',
        'show_keybinds = ["prefix+?"]',
        'next_workspace = ["ctrl+i"]',
        'prev_workspace = ["ctrl+u"]',
        'toggle_sidebar = ["prefix+b", "<leader>n"]',
        "[workspaces]",
        'work     = { color = "blue",  home = "https://intranet.example" }',
        'admin    = { color = "red",   autofill = false }',
        'personal = { color = "green" }',
        "[modal]",
        'leader = " "',
        "timeout_ms = 800",
        "[modal.normal]",
        '"j" = "scroll.down"',
        '"d" = "scroll.half_down"',
        '"u" = "scroll.half_up"',
        '"gt" = "tab.next"',
        '"<leader>ff" = "goto.picker"',
        "[theme]",
        'source = "omarchy"',
        'font = "CaskaydiaMono Nerd Font"',
        "[unbind]",
        "normal = []",
      ),
    );
    expect(r.errors).toEqual([]);
  });
});

describe("parseConfig: errors carry line numbers", () => {
  test("an unknown action names the line, the path and a suggestion", () => {
    const e = oneError(toml("schema = 1", "[keys]", 'new_tabb = ["prefix+c"]'));
    expect(e).toMatchObject({ line: 3, path: "keys.new_tabb", suggestion: "new_tab" });
    expect(formatConfigError(e, "config.toml")).toBe(
      'config.toml:3: keys.new_tabb: unknown action "new_tabb" (did you mean "new_tab"?)',
    );
  });

  // docs/specs/firefox-surfaces-trim.md decision 12: a config written before the action went
  // says why it no longer loads, instead of suggesting a look-alike action.
  test.each([
    [
      toml("schema = 1", "[keys]", 'ai_chatbot_sidebar = ["ctrl+alt+x"]'),
      "keys.ai_chatbot_sidebar",
    ],
    [toml("schema = 1", "[modal.normal]", '"gx" = "browser.sidebar_chatbot"'), "modal.normal.gx"],
  ])("a removed action is an error that says it was removed (%#)", (text, path) => {
    const e = oneError(text);
    expect(e).toMatchObject({ line: 3, path });
    expect(e.suggestion).toBeUndefined();
    expect(e.message).toMatch(/was removed: Firefox's AI chatbot is off in Vimma/);
  });

  // Regression (found by the fuzzer, seed 1027517388, issue #134): an action name with a `[`
  // made parseConfig throw "RangeError: Invalid array length" instead of reporting it.
  // Since #1474's follow-up, an unknown action with no close match is a skipped binding.
  test("an unknown action whose name is not a bare key is a warning, not a throw", () => {
    const r = parseConfig(toml("schema = 1", "[keys]", '"c[mmand" = "/"'));
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([
      { line: 3, path: 'keys."c[mmand"', message: 'unknown action "c[mmand"; skipped' },
    ]);
  });

  // The same crash from the issue's own seed (2487349044): the name reached through dotted keys.
  test("an unknown action named through dotted keys with a `[` is a warning, not a throw", () => {
    const r = parseConfig(toml("schema = 1", `'keys'.'mod['."github.com" = "github.com"`));
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([
      { line: 2, path: 'keys."mod["', message: 'unknown action "mod["; skipped' },
    ]);
  });

  test("a TOML syntax error has line and column, and no config", () => {
    const e = oneError(toml("schema = 1", "", "[keys]", "new_tab = prefix+c"));
    expect(e.line).toBe(4);
    expect(e.column).toBeGreaterThan(0);
    expect(e.path).toBe("");
    expect(formatConfigError(e, "config.toml")).toMatch(/^config\.toml:4:\d+: \S/);
  });

  test.each([
    ["-5", /0 and 10000/],
    ["20000", /0 and 10000/],
    ["12.5", /integer/],
    ['"800"', /expected an integer, got a string/],
  ])("timeout_ms = %s is an error", (v, msg) => {
    const e = oneError(toml("[modal]", `timeout_ms = ${v}`));
    expect(e).toMatchObject({ line: 2, path: "modal.timeout_ms" });
    expect(e.message).toMatch(msg);
  });

  test("a non-string leader is a type error", () => {
    expect(oneError(toml("[modal]", "leader = 1")).path).toBe("modal.leader");
  });

  test("an unknown key in [modal] says key, not mode, and suggests", () => {
    const e = oneError(toml("[modal]", 'leadr = ","'));
    expect(e).toMatchObject({ line: 2, path: "modal.leadr", suggestion: "leader" });
    expect(e.message).toBe('unknown key "leadr"');
  });

  test.each([
    ["[modal]\ntimeout_ms = 1e3", "modal.timeout_ms", /expected an integer, got a float/],
    ["[modal]\ntimeout_ms = 800.0", "modal.timeout_ms", /expected an integer, got a float/],
  ])("%j: TOML floats are not integers", (text, path, msg) => {
    const e = oneError(text);
    expect(e.path).toBe(path);
    expect(e.message).toMatch(msg);
  });

  test("an unterminated array hints at the line that opened it", () => {
    const e = oneError(toml("[keys]", 'new_tab = ["prefix+c",', "", "[theme]"));
    expect(e.message).toMatch(/unclosed "\[" opened at line 2\?/);
  });

  test("a bracket inside a string or comment does not count as unclosed", () => {
    const e = oneError(toml('a = "[" # [', "b = '['", "c = ="));
    expect(e.line).toBe(3);
    expect(e.message).not.toMatch(/unclosed/);
  });

  test.each([
    ["work = { home = 3 }", "workspaces.work.home", /expected a string, got an integer/],
    ["work = { icon = true }", "workspaces.work.icon", /expected a string, got a boolean/],
    ["work = { color = 1979-05-27 }", "workspaces.work.color", /got a date/],
  ])("workspace type error %s", (line, path, msg) => {
    const e = oneError(toml("[workspaces]", line));
    expect(e.path).toBe(path);
    expect(e.message).toMatch(msg);
  });

  test("[theme] source of the wrong type is an error", () => {
    expect(oneError(toml("[theme]", "source = 1")).message).toMatch(/expected a string/);
  });

  test("[unbind] with a string instead of a list is an error", () => {
    expect(oneError(toml("[unbind]", 'normal = "x"')).message).toMatch(/list of keys or "all"/);
  });

  test("an unknown mode table suggests the closest mode", () => {
    const e = oneError(toml("[modal.nromal]", '"j" = "scroll.down"'));
    expect(e).toMatchObject({ line: 1, path: "modal.nromal", suggestion: "normal" });
  });

  test("a mode table that is not a table is a type error", () => {
    expect(oneError(toml("[modal]", 'normal = "x"')).path).toBe("modal.normal");
  });

  test("an unknown mode under [unbind] suggests the closest mode", () => {
    const e = oneError(toml("[unbind]", 'insrt = ["j"]'));
    expect(e).toMatchObject({ line: 2, path: "unbind.insrt", suggestion: "insert" });
  });

  test("a bad binding inside a multi-line array points at its own line", () => {
    const e = oneError(toml("[keys]", "new_tab = [", '  "prefix+c",', '  "ctrl+bogus",', "]"));
    expect(e).toMatchObject({ line: 4, path: "keys.new_tab[1]" });
  });

  test("a bad modal action points at its line and suggests", () => {
    const e = oneError(toml("[modal.normal]", '"j" = "scroll.dwn"'));
    expect(e).toMatchObject({ line: 2, path: "modal.normal.j", suggestion: "scroll.down" });
  });

  test("a conflict between two of the user's bindings points at the second one's line", () => {
    const e = oneError(
      toml("schema = 1", "", "[keys]", 'new_tab = ["ctrl+alt+p"]', 'close_tab = ["ctrl+alt+p"]'),
    );
    expect(e).toMatchObject({ line: 5, path: "keys.close_tab" });
    expect(e.message).toMatch(/already bound to new_tab/);
  });

  test("an error on an alias names the alias the user wrote, at its line", () => {
    // prev_workspace is an alias (spec m0-core-dispatcher); compileKeymap's canonical name is
    // previous_workspace
    const e = oneError(
      toml("[keys]", 'new_tab = ["ctrl+alt+p"]', 'prev_workspace = ["ctrl+alt+p"]'),
    );
    expect(e).toMatchObject({ line: 3, path: "keys.prev_workspace" });
    expect(e.message).toMatch(/already bound to new_tab/);
    expect(e.message).not.toMatch(/previous_workspace/);
  });

  test("a conflict naming the user's alias as the other binding uses the alias", () => {
    const e = oneError(
      toml("[keys]", 'prev_workspace = ["ctrl+alt+p"]', 'new_tab = ["ctrl+alt+p"]'),
    );
    expect(e.message).toMatch(/already bound to prev_workspace/);
  });

  test("an error on an alias quotes the user's own key text as written", () => {
    const e = oneError(toml("[keys]", 'prev_workspace = "ctrl+previous_workspace"'));
    expect(e).toMatchObject({ line: 2, path: "keys.prev_workspace" });
    expect(e.message).toBe('unknown key "previous_workspace" in "ctrl+previous_workspace"');
  });

  test("an error on an alias still names the alias where it names the action", () => {
    const e = oneError(
      toml("[keys]", 'prev_workspace = ["ctrl+alt+p"]', 'new_tab = ["ctrl+alt+p"]'),
    );
    expect(e.message).toBe('"ctrl+alt+p" is already bound to prev_workspace in normal mode');
  });

  test("an unknown top-level table suggests the closest one", () => {
    const e = oneError(toml("[thmee]", 'source = "file"'));
    expect(e).toMatchObject({ line: 1, path: "thmee", suggestion: "theme" });
  });

  test("a top-level section with the wrong type is an error", () => {
    expect(oneError(toml('keys = "ctrl+b"')).message).toMatch(/expected a table, got a string/);
    expect(oneError(toml("workspaces = []")).message).toMatch(/got an array/);
  });

  test.each([
    ['work = { color = "blu" }', "workspaces.work.color", "blue"],
    ['work = { icon = "brifcase" }', "workspaces.work.icon", "briefcase"],
    ['work = { colour = "blue" }', "workspaces.work.colour", "color"],
  ])("workspace %s is an error with a suggestion", (line, path, suggestion) => {
    const e = oneError(toml("[workspaces]", line));
    expect(e).toMatchObject({ line: 2, path, suggestion });
  });

  test.each([
    ['work = { home = "javascript:alert(1)" }', "workspaces.work.home"],
    ['work = { home = "https://a b" }', "workspaces.work.home"],
    ['work = { autofill = "no" }', "workspaces.work.autofill"],
    ["work = { color = 3 }", "workspaces.work.color"],
    ['"" = {}', 'workspaces.""'],
    [`${"w".repeat(33)} = {}`, `workspaces.${"w".repeat(33)}`],
    ['"tab\\there" = {}', 'workspaces."tab\\there"'],
    ['work = "blue"', "workspaces.work"],
  ])("workspace %s is an error", (line, path) => {
    expect(oneError(toml("[workspaces]", line)).path).toBe(path);
  });

  test.each([
    ['source = "omarchy-ish"', "theme.source", /"omarchy" or "file"/],
    ['font = "x; color: red"', "theme.font", /must not contain/],
    ['font = ""', "theme.font", /1 to 200/],
    ["font = 12", "theme.font", /expected a string/],
    ['sorce = "file"', "theme.sorce", /unknown key/],
    ['colors = "red"', "theme.colors", /expected a table/],
  ])("[theme] %s is an error", (line, path, msg) => {
    const e = oneError(toml("[theme]", line));
    expect(e).toMatchObject({ line: 2, path });
    expect(e.message).toMatch(msg);
  });

  test.each([
    ['acent = "#ffffff"', "theme.colors.acent", /unknown colour/, "accent"],
    ['accent = "blue"', "theme.colors.accent", /hex colour/, undefined],
    ['mode = "dim"', "theme.colors.mode", /"dark" or "light"/, undefined],
    // docs/specs/multiple-splits.md decision 11.
    ['split_3 = "orange"', "theme.colors.split_3", /hex colour/, undefined],
    ['split_10 = "#ffffff"', "theme.colors.split_10", /unknown colour/, "split_1"],
    ['logo_text = "grey"', "theme.colors.logo_text", /hex colour/, undefined],
    // Issue #2846.
    ['hint_background = "navy"', "theme.colors.hint_background", /hex colour/, undefined],
    ['hint_text = "#fff8"', "theme.colors.hint_text", /hex colour/, undefined],
    ["hint_typed = 1", "theme.colors.hint_typed", /hex colour/, undefined],
    ['hint_txt = "#ffffff"', "theme.colors.hint_txt", /unknown colour/, "hint_text"],
  ])("[theme.colors] %s is an error", (line, path, msg, suggestion) => {
    const e = oneError(toml("[theme.colors]", line));
    expect(e).toMatchObject({ line: 2, path });
    expect(e.suggestion).toBe(suggestion);
    expect(e.message).toMatch(msg);
  });

  test("all schema errors are reported at once, in file order", () => {
    const errors = errorsOf(
      toml("[modal]", "timeout_ms = -1", "[workspaces]", 'w = { color = "x" }', "[thme]"),
    );
    expect(errors.map((e) => e.line)).toEqual([2, 4, 5]);
  });

  test("keymap errors are not reported while the keymap tables have schema errors", () => {
    const errors = errorsOf(toml("[keys]", 'new_tabb = ["x"]', "[modal]", "timeout_ms = -1"));
    expect(errors.map((e) => e.path)).toEqual(["modal.timeout_ms"]);
  });

  test("formatConfigError without a line names only the file", () => {
    expect(formatConfigError({ path: "", message: "boom" }, "c.toml")).toBe("c.toml: boom");
    expect(formatConfigError({ path: "a.b", message: "boom", line: 2, column: 3 }, "c.toml")).toBe(
      "c.toml:2:3: a.b: boom",
    );
  });
});

describe("mergeWithDefaults", () => {
  test("fills every section", () => {
    expect(mergeWithDefaults({})).toEqual({
      keys: {},
      modal: {},
      unbind: {},
      commands: {},
      workspaces: [],
      theme: { source: "omarchy", name: "vimma", font: "monospace", fontSize: 13, colors: {} },
      panes: { max: 8, layout: "dwindle", mainSize: 0.6, maxSplits: 9, newTab: "alone" },
      hintChars: "asdfghjkl",
      hintFilter: "label",
      sites: [],
      routes: [],
      tabRules: [],
      routing: { defaultWorkspace: null },
      firefox: {
        disable: "all",
        enable: [],
      },
      insertEditing: true,
      bookmarks: { root: "workspace", bookmarklets: "none", writeBack: "all" },
      panel: { numbers: "absolute" },
      scroll: { step: 60 },
      private: { placement: "swap" },
      mcp: {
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
      },
      ui: {
        toolbar: "hidden",
        toolbarSet: false,
        bookmarksToolbar: null,
        pdfOutline: "shown",
        tabline: "auto",
        tablineWidth: 14,
        tablineMouse: false,
        noticeMs: 1500,
        urlbarPosition: "top",
      },
      statusbar: { tab: true, progress: "off", show: "always" },
      downloads: { notice: true, notify: "plain" },
      files: { textExtensions: [...TEXT_EXTENSIONS_DEFAULT] },
      tabs: {
        sleepAfter: 120,
        sleepOnLowMemory: true,
        closeLast: "picker",
        searchClosed: "last",
        newTab: "end",
      },
      passwords: { save: true, fillOnLoad: true, manager: "auto", fillCommand: "" },
      updates: { check: true, releaseNotes: true },
      search: null,
      agent: {
        default: null,
        localOnly: false,
        maxRunning: 3,
        maxSteps: null,
        maxTokens: 2_000_000,
        maxCost: 2,
        keepDays: null,
        keepResults: null,
        tools: null,
        help: false,
        providers: [],
      },
    });
  });
});

describe("reloadConfig keeps the last good config", () => {
  const good = toml("[keys]", 'new_tab = ["ctrl+alt+c"]');
  const broken = toml("[keys]", "new_tab = ctrl+alt+c");

  test("with no previous config, valid text becomes active", () => {
    const r = reloadConfig(null, good);
    expect(r.kept).toBe(false);
    expect(r.errors).toEqual([]);
    expect(r.active.keymap.bindingsFor("new_tab")).toContain("ctrl+alt+c");
  });

  test("with no previous config, broken text activates the defaults", () => {
    const r = reloadConfig(null, broken);
    expect(r.kept).toBe(true);
    expect(r.errors).toHaveLength(1);
    expect(r.active.config).toEqual(mergeWithDefaults({}));
    expect(r.active.keymap.bindingsFor("new_tab")).toContain("prefix+c");
  });

  test("broken text keeps the previous config active, unchanged", () => {
    const first = reloadConfig(null, good).active;
    const r = reloadConfig(first, broken);
    expect(r.kept).toBe(true);
    expect(r.active).toBe(first);
    expect(r.errors[0]?.line).toBe(2);
  });

  test("on macOS the keymap, and the defaults it falls back to, are macOS's (#386)", () => {
    const mac = { mac: true };
    expect(parseConfig(good, mac).keymap?.bindingsFor("history_back")).toContain("meta+left");
    expect(parseConfig(good).keymap?.bindingsFor("history_back")).toContain("alt+left");
    const r = reloadConfig(null, broken, mac);
    expect(r.kept).toBe(true);
    expect(r.active.keymap.bindingsFor("select_last_tab")).toEqual(["meta+9"]);
    const urlbar = reloadConfig(null, good, mac).active.keymap.bindingsFor("focus_urlbar");
    expect(urlbar.slice(0, 2)).toEqual(["ctrl+l", "meta+l"]);
  });

  test("valid text replaces the previous config", () => {
    const first = reloadConfig(null, good).active;
    const r = reloadConfig(first, "");
    expect(r.kept).toBe(false);
    expect(r.active).not.toBe(first);
    expect(r.active.keymap.bindingsFor("new_tab")).toContain("prefix+c");
  });
});

// docs/specs/tab-sleep.md decisions 11 and 12, Behaviour 6.
describe("[tabs] and [sites] sleep", () => {
  test("[tabs] sleep_after accepts 0 and 5 to 10080, and rejects other numbers and types", () => {
    expect(parseConfig(toml()).config?.tabs).toEqual({
      sleepAfter: 120,
      sleepOnLowMemory: true,
      closeLast: "picker",
      searchClosed: "last",
      newTab: "end",
    });
    for (const v of [0, 5, 120, 10080]) {
      expect(parseConfig(toml("[tabs]", `sleep_after = ${v}`)).config?.tabs).toEqual({
        sleepAfter: v,
        sleepOnLowMemory: true,
        closeLast: "picker",
        searchClosed: "last",
        newTab: "end",
      });
    }
    for (const v of ["1", "4", "10081", "-5"]) {
      expect(oneError(toml("[tabs]", `sleep_after = ${v}`))).toEqual({
        line: 2,
        path: "tabs.sleep_after",
        message: "must be 0 (never) or an integer between 5 and 10080 (minutes)",
      });
    }
    expect(oneError(toml("[tabs]", "sleep_after = 2.5"))).toMatchObject({
      path: "tabs.sleep_after",
      message: "expected an integer, got a float",
    });
    expect(oneError(toml("[tabs]", 'sleep_after = "120"'))).toMatchObject({
      path: "tabs.sleep_after",
      message: "expected an integer, got a string",
    });
    // Not a near miss of sleep_after: skipped with a warning (#1474).
    expect(parseConfig(toml("[tabs]", "sleep = 120")).warnings).toEqual([
      { line: 2, path: "tabs.sleep", message: 'unknown key "sleep"; skipped' },
    ]);
  });

  // Decision 21, Behaviour 17.
  test("[tabs] sleep_on_low_memory accepts a boolean and rejects other types", () => {
    expect(parseConfig(toml()).config?.tabs.sleepOnLowMemory).toBe(true);
    for (const v of [true, false]) {
      expect(parseConfig(toml("[tabs]", `sleep_on_low_memory = ${v}`)).config?.tabs).toEqual({
        sleepAfter: 120,
        sleepOnLowMemory: v,
        closeLast: "picker",
        searchClosed: "last",
        newTab: "end",
      });
    }
    expect(
      parseConfig(toml("[tabs]", "sleep_after = 0", "sleep_on_low_memory = true")).config?.tabs,
    ).toEqual({
      sleepAfter: 0,
      sleepOnLowMemory: true,
      closeLast: "picker",
      searchClosed: "last",
      newTab: "end",
    });
    expect(oneError(toml("[tabs]", 'sleep_on_low_memory = "no"'))).toEqual({
      line: 2,
      path: "tabs.sleep_on_low_memory",
      message: "expected a boolean, got a string",
    });
  });

  test('[sites."<host>"] sleep accepts a boolean and rejects other types', () => {
    const c = parseConfig(
      toml('[sites."example.com"]', "sleep = false", '[sites."a.example.com"]', "sleep = true"),
    ).config;
    expect(c?.sites).toEqual([
      { match: "example.com", insert: "auto", sleep: false },
      { match: "a.example.com", insert: "auto", sleep: true },
    ]);
    expect(parseConfig(toml('[sites."b.com"]', 'insert = "never"')).config?.sites).toEqual([
      { match: "b.com", insert: "never", sleep: true },
    ]);
    expect(oneError(toml('[sites."example.com"]', 'sleep = "no"'))).toEqual({
      line: 2,
      path: 'sites."example.com".sleep',
      message: "expected a boolean, got a string",
    });
  });

  test("defaults.toml sets [tabs] sleep_after = 120", () => {
    // On for everyone (spec, Delivery slice 4): the table is set, not a commented example.
    expect(formatDefaultsToml()).toMatch(
      /^\[tabs\]\nsleep_after = 120 .*\nsleep_on_low_memory = true .*$/m,
    );
    expect(formatDefaultsToml()).toMatch(/^# sleep = false +# .*$/m);
  });
});

// docs/specs/tab-colors.md, behaviours 1, 4 and 13: [sites."<host>"] tab_color.
describe('[sites."<host>"] tab_color', () => {
  const NAMES = "yellow, orange, red, pink, purple, violet, blue, cyan or green";
  /** The warnings of a file that is applied. */
  function skipped(text: string) {
    const r = parseConfig(text);
    expect(r.errors).toEqual([]);
    expect(r.config).not.toBeNull();
    return r;
  }

  test("tab_color takes the nine names and refuses gray, toolbar, a hex value and a number", () => {
    for (const c of ["yellow", "orange", "red", "pink", "purple", "violet", "blue", "cyan"]) {
      const r = parseConfig(toml('[sites."example.com"]', `tab_color = "${c}"`));
      expect(r.errors).toEqual([]);
      expect(r.warnings).toEqual([]);
      expect(r.config?.sites).toEqual([
        { match: "example.com", insert: "auto", sleep: true, tabColor: c },
      ]);
    }
    expect(
      parseConfig(toml('[sites."example.com"]', 'tab_color = "green"', "sleep = false")).config
        ?.sites,
    ).toEqual([{ match: "example.com", insert: "auto", sleep: false, tabColor: "green" }]);
    expect(
      parseConfig(toml('[sites."example.com"]', 'tab_color = "turquoise"')).config?.sites,
    ).toEqual([{ match: "example.com", insert: "auto", sleep: true, tabColor: "cyan" }]);
    for (const gray of ["gray", "toolbar"]) {
      const r = skipped(toml('[sites."example.com"]', `tab_color = "${gray}"`));
      expect(r.warnings).toEqual([
        {
          line: 2,
          path: 'sites."example.com".tab_color',
          message: `"${gray}" is not a tab colour: a tab's number is drawn in it already; use ${NAMES}`,
        },
      ]);
      expect(r.config?.sites).toEqual([{ match: "example.com", insert: "auto", sleep: true }]);
    }
    for (const [value, got] of [
      ['"#ff0000"', 'unknown colour "#ff0000"; use ' + NAMES],
      ['""', 'unknown colour ""; use ' + NAMES],
      ["1", `expected a colour name, got an integer; use ${NAMES}`],
      ["true", `expected a colour name, got a boolean; use ${NAMES}`],
    ] as const) {
      const r = skipped(toml('[sites."example.com"]', `tab_color = ${value}`));
      expect(r.warnings.map((w) => [w.line, w.path, w.message])).toEqual([
        [2, 'sites."example.com".tab_color', got],
      ]);
      expect(r.config?.sites).toEqual([{ match: "example.com", insert: "auto", sleep: true }]);
    }
  });

  test("an unknown tab colour suggests the closest name", () => {
    const r = skipped(toml('[sites."example.com"]', 'tab_color = "rd"'));
    expect(r.warnings).toEqual([
      {
        line: 2,
        path: 'sites."example.com".tab_color',
        message: 'unknown colour "rd"',
        suggestion: "red",
      },
    ]);
    expect(formatConfigError(r.warnings[0] as ConfigError, "config.toml")).toBe(
      'config.toml:2: sites."example.com".tab_color: unknown colour "rd" (did you mean "red"?)',
    );
    for (const [typed, near] of [
      ["purpel", "purple"],
      ["Red", "red"],
      ["turqoise", "turquoise"],
    ]) {
      const w = skipped(toml('[sites."example.com"]', `tab_color = "${typed}"`)).warnings;
      expect(w.map((x) => [x.message, x.suggestion])).toEqual([
        [`unknown colour "${typed}"`, near],
      ]);
    }
  });

  test("a bad tab colour leaves the rest of the config applied", () => {
    const r = skipped(
      toml(
        "[ui]",
        "tabline_width = 20",
        '[sites."example.com"]',
        'tab_color = "rd"',
        'insert = "never"',
        '[sites."mail.example.com"]',
        'tab_color = "red"',
      ),
    );
    expect(r.warnings.map((w) => w.path)).toEqual(['sites."example.com".tab_color']);
    expect(r.config?.ui.tablineWidth).toBe(20);
    expect(r.config?.sites).toEqual([
      { match: "example.com", insert: "never", sleep: true },
      { match: "mail.example.com", insert: "auto", sleep: true, tabColor: "red" },
    ]);
  });

  test("defaults.toml lists tab_color under [sites] with an example", () => {
    expect(formatDefaultsToml()).toMatch(/^# tab_color = "red" +# .*$/m);
  });
});

// docs/specs/tab-colors.md, behaviours 2 and 13: [[tab_rules]] with color.
describe("[[tab_rules]] color", () => {
  /** The warnings of a file that is applied, as [line, path, message, suggestion]. */
  function skipped(...lines: string[]) {
    const r = parseConfig(toml(...lines));
    expect(r.errors).toEqual([]);
    expect(r.config).not.toBeNull();
    return {
      warnings: r.warnings.map((w) => [w.line, w.path, w.message, w.suggestion]),
      rules: r.config?.tabRules,
    };
  }

  test("a domain or a url rule with a colour is read in file order", () => {
    const r = parseConfig(
      toml(
        "[[tab_rules]]",
        'url = "https://github.com/vimma-browser/"',
        'color = "green"',
        "[[tab_rules]]",
        'domain = "*.Corp.Example."',
        'color = "turquoise"',
      ),
    );
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.config?.tabRules).toEqual([
      { index: 1, url: "https://github.com/vimma-browser/", color: "green" },
      { index: 2, domain: { host: "corp.example", sub: true, ip: false }, color: "cyan" },
    ]);
    expect(parseConfig("").config?.tabRules).toEqual([]);
    expect(mergeWithDefaults({}).tabRules).toEqual([]);
  });

  test("a [[tab_rules]] rule needs exactly one of domain and url, and a key to set", () => {
    const r = skipped(
      "[[tab_rules]]",
      'color = "red"',
      "[[tab_rules]]",
      'domain = "example.com"',
      'url = "https://example.com/"',
      'color = "red"',
      "[[tab_rules]]",
      'domain = "example.com"',
      "[[tab_rules]]",
      'domain = "https://example.com/x"',
      'color = "red"',
      "[[tab_rules]]",
      'url = "example.com/x"',
      'color = "red"',
      "[[tab_rules]]",
      "url = 3",
      'color = "red"',
      "[[tab_rules]]",
      'domain = "example.org"',
      'color = "blue"',
      "[[tab_rules]]",
      'domian = "example.com"',
      'color = "red"',
      "[[tab_rules]]",
      'domain = "example.com"',
      'shade = "dark"',
    );
    expect(r.warnings).toEqual([
      [1, "tab_rules[0]", "a rule needs domain or url", undefined],
      [5, "tab_rules[1].url", "use domain or url, not both", undefined],
      [7, "tab_rules[2]", "a rule needs color, prefix, suffix or label", undefined],
      [
        10,
        "tab_rules[3].domain",
        'must be a hostname like "github.com" or "*.corp.example", without scheme, port or path',
        "example.com",
      ],
      [
        13,
        "tab_rules[4].url",
        'must be a URL like "file:///home/me/work/" or "about:preferences"',
        undefined,
      ],
      [16, "tab_rules[5].url", "expected a string, got an integer", undefined],
      // A typo that suggests the missing key is told once; an unrelated one does not hide it.
      [22, "tab_rules[7].domian", 'unknown key "domian"; skipped', "domain"],
      [24, "tab_rules[8]", "a rule needs color, prefix, suffix or label", undefined],
      [26, "tab_rules[8].shade", 'unknown key "shade"; skipped', undefined],
    ]);
    // Each bad rule is left out; the good one still applies.
    expect(r.rules).toEqual([
      { index: 7, domain: { host: "example.org", sub: false, ip: false }, color: "blue" },
    ]);
  });

  test("an unknown key in a [[tab_rules]] rule is a warning with a suggestion", () => {
    const r = skipped(
      "[[tab_rules]]",
      'domain = "example.com"',
      'colour = "red"',
      "[[tab_rules]]",
      'domain = "example.org"',
      'color = "blue"',
      'shade = "dark"',
    );
    expect(r.warnings).toEqual([
      [3, "tab_rules[0].colour", 'unknown key "colour"; skipped', "color"],
      [7, "tab_rules[1].shade", 'unknown key "shade"; skipped', undefined],
    ]);
    // The unknown key is left out: the first rule has nothing to set, the second still applies.
    expect(r.rules).toEqual([
      { index: 2, domain: { host: "example.org", sub: false, ip: false }, color: "blue" },
    ]);
  });

  test("a rule's colour takes the tab colour names, with the same warnings as tab_color", () => {
    const NAMES = "yellow, orange, red, pink, purple, violet, blue, cyan or green";
    const r = skipped(
      "[[tab_rules]]",
      'domain = "a.example"',
      'color = "rd"',
      "[[tab_rules]]",
      'domain = "b.example"',
      'color = "gray"',
      "[[tab_rules]]",
      'domain = "c.example"',
      'color = "#ff0000"',
      "[[tab_rules]]",
      'domain = "d.example"',
      "color = 1",
    );
    expect(r.warnings).toEqual([
      [3, "tab_rules[0].color", 'unknown colour "rd"', "red"],
      [
        6,
        "tab_rules[1].color",
        `"gray" is not a tab colour: a tab's number is drawn in it already; use ${NAMES}`,
        undefined,
      ],
      [9, "tab_rules[2].color", `unknown colour "#ff0000"; use ${NAMES}`, undefined],
      [12, "tab_rules[3].color", `expected a colour name, got an integer; use ${NAMES}`, undefined],
    ]);
    expect(r.rules).toEqual([]);
  });

  test("a bad [[tab_rules]] value leaves the rest of the config applied", () => {
    for (const lines of [
      ["tab_rules = 3"],
      ["tab_rules = [1]"],
      ["[tab_rules]", 'domain = "example.com"'],
    ]) {
      const r = parseConfig(toml(...lines, "[ui]", "tabline_width = 20"));
      expect(r.errors, lines.join(" ")).toEqual([]);
      expect(r.warnings.map((w) => w.path)).toEqual([
        lines.length === 1 && lines[0] === "tab_rules = [1]" ? "tab_rules[0]" : "tab_rules",
      ]);
      expect(r.config?.ui.tablineWidth).toBe(20);
      expect(r.config?.tabRules).toEqual([]);
    }
  });

  test("defaults.toml lists [[tab_rules]] with an example", () => {
    expect(formatDefaultsToml()).toMatch(/^# \[\[tab_rules\]\]/m);
    expect(formatDefaultsToml()).toMatch(
      /^# url = "https:\/\/github\.com\/vimma-browser\/" +# .*$/m,
    );
    expect(formatDefaultsToml()).toMatch(/^# color = "green" +# .*$/m);
  });
});

// docs/specs/close-last-tab.md, behaviour 1: [tabs] close_last.
describe("[tabs] close_last", () => {
  test('defaults to "picker" when absent', () => {
    expect(parseConfig("").config?.tabs.closeLast).toBe("picker");
    expect(mergeWithDefaults({}).tabs.closeLast).toBe("picker");
    expect(formatDefaultsToml()).toMatch(/^close_last = "picker" +# .*$/m);
  });

  test.each([["picker"], ["new_tab"], ["ask"], ["quit"], ["keep"]])(
    'close_last = "%s" is accepted',
    (value) => {
      const r = parseConfig(toml("[tabs]", `close_last = "${value}"`));
      expect(r.errors).toEqual([]);
      expect(r.config?.tabs.closeLast).toBe(value);
    },
  );

  test("any other value or type is an error, with the nearest value when one is close", () => {
    expect(oneError(toml("[tabs]", 'close_last = "close"'))).toEqual({
      line: 2,
      path: "tabs.close_last",
      message: 'must be "picker", "new_tab", "ask", "quit" or "keep"',
    });
    expect(oneError(toml("[tabs]", 'close_last = "newtab"'))).toEqual({
      line: 2,
      path: "tabs.close_last",
      message: 'must be "picker", "new_tab", "ask", "quit" or "keep"',
      suggestion: "new_tab",
    });
    expect(oneError(toml("[tabs]", "close_last = true"))).toEqual({
      line: 2,
      path: "tabs.close_last",
      message: "expected a string, got a boolean",
    });
  });
});

// docs/specs/tab-search.md, decision 3 (since changed): where recently closed tabs go in tab search.
describe("[tabs] search_closed", () => {
  test('defaults to "last" when absent', () => {
    expect(parseConfig("").config?.tabs.searchClosed).toBe("last");
    expect(mergeWithDefaults({}).tabs.searchClosed).toBe("last");
    expect(formatDefaultsToml()).toMatch(/^search_closed = "last" +# .*$/m);
  });

  test.each([["last"], ["ranked"], ["off"]])('search_closed = "%s" is accepted', (value) => {
    const r = parseConfig(toml("[tabs]", `search_closed = "${value}"`));
    expect(r.errors).toEqual([]);
    expect(r.config?.tabs.searchClosed).toBe(value);
  });

  test("any other value or type is an error, with the nearest value when one is close", () => {
    expect(oneError(toml("[tabs]", 'search_closed = "never"'))).toEqual({
      line: 2,
      path: "tabs.search_closed",
      message: 'must be "last", "ranked" or "off"',
    });
    expect(oneError(toml("[tabs]", 'search_closed = "rank"'))).toEqual({
      line: 2,
      path: "tabs.search_closed",
      message: 'must be "last", "ranked" or "off"',
      suggestion: "ranked",
    });
    expect(oneError(toml("[tabs]", "search_closed = false"))).toEqual({
      line: 2,
      path: "tabs.search_closed",
      message: "expected a string, got a boolean",
    });
  });
});

// docs/specs/new-tab-place.md behaviour 1: where a new tab goes in the tab line.
describe("[tabs] new_tab", () => {
  test('defaults to "end" when absent, and the defaults file lists it', () => {
    expect(parseConfig("").config?.tabs.newTab).toBe("end");
    expect(mergeWithDefaults({}).tabs.newTab).toBe("end");
    expect(formatDefaultsToml()).toMatch(/^new_tab = "end" +# .*$/m);
  });

  test.each([["end"], ["after"], ["before"]])('new_tab = "%s" is accepted', (value) => {
    const r = parseConfig(toml("[tabs]", `new_tab = "${value}"`));
    expect(r.errors).toEqual([]);
    expect(r.config?.tabs.newTab).toBe(value);
  });

  test("any other value or type is an error, with the nearest value when one is close", () => {
    expect(oneError(toml("[tabs]", 'new_tab = "left"'))).toEqual({
      line: 2,
      path: "tabs.new_tab",
      message: 'must be "end", "after" or "before"',
    });
    expect(oneError(toml("[tabs]", 'new_tab = "afte"'))).toEqual({
      line: 2,
      path: "tabs.new_tab",
      message: 'must be "end", "after" or "before"',
      suggestion: "after",
    });
    expect(oneError(toml("[tabs]", "new_tab = 1"))).toEqual({
      line: 2,
      path: "tabs.new_tab",
      message: "expected a string, got an integer",
    });
  });

  test("a near miss of the key names it", () => {
    expect(oneError(toml("[tabs]", 'new_tabs = "after"'))).toMatchObject({
      path: "tabs.new_tabs",
      suggestion: "new_tab",
    });
  });
});

// docs/specs/ui-font-size.md: an integer in CSS pixels, 9 to 32, 13 when left out.
describe("[theme] font_size", () => {
  test.each([9, 13, 32])("[theme] font_size accepts %i", (n) => {
    const r = parseConfig(toml("[theme]", `font_size = ${n}`));
    expect(r.errors).toEqual([]);
    expect(r.config?.theme.fontSize).toBe(n);
  });

  test.each(["8", "33", "13.5", '"14"', "true"])(
    "font_size %s is an error naming the range",
    (v) => {
      const e = oneError(toml("[theme]", `font_size = ${v}`));
      expect(e).toMatchObject({ line: 2, path: "theme.font_size" });
      expect(e.message).toBe("must be an integer between 9 and 32 (CSS pixels)");
    },
  );

  test("font_size left out resolves to 13", () => {
    expect(parseConfig(toml("[theme]", 'font = "monospace"')).config?.theme.fontSize).toBe(13);
    expect(mergeWithDefaults({}).theme.fontSize).toBe(13);
  });

  test("an unknown [theme] key suggests font_size", () => {
    const e = oneError(toml("[theme]", "fontsize = 14"));
    expect(e).toMatchObject({ path: "theme.fontsize", suggestion: "font_size" });
  });

  test('the annotated config has a font_size line and no "CSS font list"', () => {
    const text = formatDefaultsToml();
    expect(text).toMatch(/^font_size = 13 +# /m);
    expect(text).not.toContain("CSS font list");
  });
});

// Issue #2846: the link-hint labels' own size, in CSS pixels, over font_size's proportion.
describe("[theme] hint_font_size", () => {
  test.each([9, 18, 32])("[theme] hint_font_size accepts %i", (n) => {
    const r = parseConfig(toml("[theme]", `hint_font_size = ${n}`));
    expect(r.errors).toEqual([]);
    expect(r.config?.theme.hintFontSize).toBe(n);
  });

  test.each(["8", "33", "13.5", '"14"', "true"])(
    "hint_font_size %s is an error naming the range",
    (v) => {
      const e = oneError(toml("[theme]", `hint_font_size = ${v}`));
      expect(e).toMatchObject({ line: 2, path: "theme.hint_font_size" });
      expect(e.message).toBe("must be an integer between 9 and 32 (CSS pixels)");
    },
  );

  test("hint_font_size left out is left out: the labels follow font_size", () => {
    expect(parseConfig(toml("[theme]", "font_size = 16")).config?.theme).not.toHaveProperty(
      "hintFontSize",
    );
    expect(mergeWithDefaults({}).theme).not.toHaveProperty("hintFontSize");
  });

  test("the annotated config shows hint_font_size as an example, not a set value", () => {
    const text = formatDefaultsToml();
    expect(text).toMatch(/^# hint_font_size = \d+ +# /m);
    expect(text).not.toMatch(/^hint_font_size =/m);
  });
});

// docs/specs/agent-one-question.md behaviour 16, decision 16.
describe("[mcp] max_tabs", () => {
  test("[mcp] max_tabs takes 1 to 30 and defaults to 6", () => {
    expect(parseConfig("").config?.mcp.maxTabs).toBe(6);
    expect(mergeWithDefaults({}).mcp.maxTabs).toBe(6);
    expect(formatDefaultsToml()).toMatch(/^max_tabs = 6 +# .*$/m);
    for (const n of [1, 6, 30]) {
      const r = parseConfig(toml("[mcp]", `max_tabs = ${n}`));
      expect(r.errors).toEqual([]);
      expect(r.config?.mcp.maxTabs).toBe(n);
    }
    for (const n of [0, 31, -1]) {
      expect(oneError(toml("[mcp]", `max_tabs = ${n}`))).toEqual({
        line: 2,
        path: "mcp.max_tabs",
        message: "must be an integer between 1 and 30",
      });
    }
  });
});

// docs/specs/agent-one-question.md behaviour 14, decision 9, security.md new rule D.
describe("[mcp] ask", () => {
  test("[mcp] ask takes start and sends, and anything else is sends with a warning", () => {
    expect(parseConfig("").config?.mcp.ask).toBe("start");
    expect(mergeWithDefaults({}).mcp.ask).toBe("start");
    expect(formatDefaultsToml()).toMatch(/^ask = "start" +# .*$/m);
    for (const mode of ["start", "sends"]) {
      const r = parseConfig(toml("[mcp]", `ask = "${mode}"`));
      expect(r.errors).toEqual([]);
      expect(r.warnings).toEqual([]);
      expect(r.config?.mcp.ask).toBe(mode);
    }
    for (const value of ['"never"', '"Start"', '""', "true", "1"]) {
      const r = parseConfig(toml("[mcp]", `ask = ${value}`));
      expect(r.errors).toEqual([]);
      expect(r.config?.mcp.ask).toBe("sends");
      expect(r.warnings.map((w) => [w.line, w.path, w.message])).toEqual([
        [2, "mcp.ask", 'must be "start" or "sends": Vimma asks at each send until it is'],
      ]);
    }
  });
});

// docs/specs/download-notifications.md, decision 8: the notice when a download ends.
describe("[downloads] notice", () => {
  test("defaults to true when absent", () => {
    expect(parseConfig("").config?.downloads).toEqual({ notice: true, notify: "plain" });
    expect(mergeWithDefaults({}).downloads).toEqual({ notice: true, notify: "plain" });
    expect(formatDefaultsToml()).toMatch(/^\[downloads\]\nnotice = true +# .*$/m);
  });

  test("notice = false turns it off", () => {
    const r = parseConfig(toml("[downloads]", "notice = false"));
    expect(r.errors).toEqual([]);
    expect(r.config?.downloads).toEqual({ notice: false, notify: "plain" });
  });

  // decisions 10 and 11: the desktop notification, without a name by default.
  test('[downloads] notify takes "plain", "names" or "off"', () => {
    expect(formatDefaultsToml()).toMatch(/^notify = "plain" +# .*$/m);
    for (const v of ["plain", "names", "off"]) {
      const r = parseConfig(toml("[downloads]", `notify = "${v}"`));
      expect(r.errors).toEqual([]);
      expect(r.config?.downloads.notify).toBe(v);
    }
    expect(oneError(toml("[downloads]", 'notify = "name"'))).toMatchObject({
      path: "downloads.notify",
      message: 'must be "plain", "names" or "off"',
      suggestion: "names",
    });
    expect(oneError(toml("[downloads]", "notify = false"))).toMatchObject({
      path: "downloads.notify",
      message: "expected a string, got a boolean",
    });
  });

  test("another type is an error, a near miss names the key", () => {
    expect(oneError(toml("[downloads]", 'notice = "off"'))).toEqual({
      line: 2,
      path: "downloads.notice",
      message: "expected a boolean, got a string",
    });
    expect(oneError(toml("[downloads]", "notices = false"))).toMatchObject({
      path: "downloads.notices",
      suggestion: "notice",
    });
  });
});
