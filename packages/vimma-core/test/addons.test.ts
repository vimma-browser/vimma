import { describe, test, expect, vi } from "vitest";
import {
  addonChanged,
  addonItems,
  addonRowText,
  bestAddon,
  isListedAddon,
  removeAddonQuestion,
} from "../src/ui/addons.ts";
import {
  commandItems,
  commandRecords,
  noCommandsText,
  commandRowText,
  shortcutTakenBy,
} from "../src/ui/addon-commands.ts";
import { compileKeymap } from "../src/keys/keymap.ts";
import {
  ADDON_COMMAND_MAX,
  UNSUPPORTED_COMMANDS,
  addonTargetText,
  parseAddonTarget,
} from "../src/ui/addon-run.ts";
import { filterItems, itemId, openPicker, pickerKey } from "../src/ui/picker.ts";
import { parseCommandLine, completeCommandLine } from "../src/keys/cmdline.ts";
import { getAction } from "../src/keys/actions.ts";
import { DEFAULT_CONFIG } from "../src/config/defaults.ts";
import { comparatorOf, expectOrderSigns, hasKey } from "./comparator.ts";

import type { AddonRecord } from "../src/ui/addons.ts";
import type { CommandRecord } from "../src/ui/addon-commands.ts";

/** `value`, failing the test where it is missing. */
const defined = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Error("expected a value");
  return value;
};

const rec = (over: Partial<AddonRecord>): AddonRecord => ({
  id: "a@x",
  name: "A",
  version: "1.0",
  type: "extension",
  enabled: true,
  isSystem: false,
  isBuiltin: false,
  hidden: false,
  privateAllowed: false,
  update: false,
  ...over,
});

const records = [
  rec({ id: "ublock@x", name: "uBlock Origin", version: "1.60.0" }),
  rec({ id: "bw@x", name: "Bitwarden", version: "2024.1", privateAllowed: true }),
  rec({ id: "sys@x", name: "Form Autofill", isSystem: true, isBuiltin: true, hidden: true }),
  rec({ id: "hidden@x", name: "Hidden helper", hidden: true }),
  rec({ id: "builtin@x", name: "Builtin", isBuiltin: true }),
  rec({ id: "theme@x", name: "Dark", type: "theme" }),
  rec({ id: "off@x", name: "aardvark", enabled: false, update: true }),
];

describe("which add-ons the picker lists", () => {
  test("extensions only, never system, built-in or hidden ones", () => {
    expect(records.filter(isListedAddon).map((r) => r.id)).toEqual(["ublock@x", "bw@x", "off@x"]);
  });

  test("sorted by name, case-insensitively, then id", () => {
    const items = addonItems([...records, rec({ id: "bwz@x", name: "bitwarden" })]);
    expect(items.map((i) => i.addonId)).toEqual(["off@x", "bw@x", "bwz@x", "ublock@x"]);
    expect(items[0]).toMatchObject({ kind: "addon", display: "aardvark", enabled: false });
  });

  test("an item is selected by its add-on id", () => {
    const item = defined(addonItems([defined(records[1])])[0]);
    expect(itemId(item)).toBe("bw@x");
  });
});

describe("row text", () => {
  test("version, enabled state, private ok, pending update", () => {
    const items = addonItems(records);
    const [off, bw, ub] = [defined(items[0]), defined(items[1]), defined(items[2])];
    expect(addonRowText(bw)).toBe("2024.1 · enabled · private ok");
    expect(addonRowText(ub)).toBe("1.60.0 · enabled");
    expect(addonRowText(off)).toBe("1.0 · disabled · update");
  });

  test("a name with markup stays text in the item", () => {
    const item = defined(addonItems([rec({ name: "<b>bold</b>" })])[0]);
    expect(item.display).toBe("<b>bold</b>");
  });
});

describe("a name that shows as nothing", () => {
  test("the row reads the add-on's id, and is sorted, matched and asked about by it", () => {
    const items = addonItems([
      rec({ id: "zz@x", name: "Zebra" }),
      rec({ id: "mid@x", name: "\u202e" }),
      rec({ id: "aa@x", name: "Ant" }),
      rec({ id: "\u0007", name: "" }),
    ]);
    expect(items.map((i) => i.display)).toEqual(["Ant", "mid@x", "Unnamed add-on", "Zebra"]);
    expect(filterItems(items, "mid").map((m) => m.item.display)).toEqual(["mid@x"]);
    expect(bestAddon(items, "mid@x")?.addonId).toBe("mid@x");
    expect(removeAddonQuestion(defined(items[1]))).toBe('remove "mid@x" 1.0? (y/N)');
  });

  test("a row carries no control or bidi character of the add-on's name", () => {
    const [item] = addonItems([rec({ name: "Bit\u202ewarden\u0007" })]);
    expect(item?.display).toBe("Bitwarden");
  });

  test("the command picker names the add-on of a command by its id too", () => {
    const row = { addonId: "mid@x", name: "run", description: "Run", shortcut: "" };
    const items = commandItems(
      [
        { ...row, addon: "\u202e\u0000" },
        { ...row, addonId: "\u2066", addon: "" },
      ],
      { taken: () => null },
    );
    expect(items.map((i) => i.addon)).toEqual(["mid@x", "Unnamed add-on"]);
  });
});

describe("matching", () => {
  const items = addonItems(records);

  test("the picker matches add-ons by name only", () => {
    expect(filterItems(items, "bit").map((m) => m.item.display)).toEqual(["Bitwarden"]);
    expect(filterItems(items, "2024")).toEqual([]);
  });

  test(":addon picks the best fuzzy match, or none", () => {
    expect(bestAddon(items, "ublock")?.addonId).toBe("ublock@x");
    expect(bestAddon(items, "bwdn")?.addonId).toBe("bw@x");
    expect(bestAddon(items, "  Bitwarden ")?.addonId).toBe("bw@x");
    expect(bestAddon(items, "zzz")).toBeNull();
    expect(bestAddon(items, "")).toBeNull();
  });

  test(":addon never reaches a hidden or system add-on", () => {
    expect(bestAddon(items, "Form Autofill")).toBeNull();
    expect(bestAddon(items, "Hidden helper")).toBeNull();
  });
});

describe("picker keys on an add-on", () => {
  const s = openPicker(addonItems(records), { activeId: "bw@x" });

  test.each([
    ["o", "options"],
    ["x", "toggle"],
    ["d", "remove"],
    ["u", "update"],
    ["shift+p", "private"],
  ])("%s → %s on the selected add-on", (key, op) => {
    expect(pickerKey(s, key).effect).toEqual({ type: "addon", op, id: "bw@x" });
  });

  test("Enter selects it (opens the popup); Esc and q close", () => {
    expect(pickerKey(s, "enter").effect).toEqual({ type: "select", id: "bw@x" });
    expect(pickerKey(s, "esc").effect).toEqual({ type: "close" });
    expect(pickerKey(s, "q").effect).toEqual({ type: "close" });
  });

  test("in search mode the op keys type", () => {
    const searching = pickerKey(s, "/").state;
    const { state, effect } = pickerKey(searching, "x");
    expect(effect).toBeNull();
    expect(state.query).toBe("x");
  });

  test("the op keys do nothing on an empty list", () => {
    const empty = openPicker([]);
    expect(pickerKey(empty, "x").effect).toBeNull();
  });
});

describe("remove: the question and the stale-answer guard", () => {
  const bw = defined(addonItems(records)[1]);

  test("the question names the add-on and its version", () => {
    expect(removeAddonQuestion(bw)).toBe('remove "Bitwarden" 2024.1? (y/N)');
  });

  test("changed: gone, renamed or another version; not by enabling or private access", () => {
    expect(addonChanged(bw, null)).toBe(true);
    expect(addonChanged(bw, { ...bw, display: "Bitwarden 2" })).toBe(true);
    expect(addonChanged(bw, { ...bw, version: "2024.2" })).toBe(true);
    expect(addonChanged(bw, { ...bw, enabled: false, privateAllowed: false })).toBe(false);
  });
});

describe("keys and commands", () => {
  test("prefix+e opens the picker by default", () => {
    expect(getAction("addon_picker")?.id).toBe("addons.picker");
    expect(DEFAULT_CONFIG.keys?.addon_picker).toEqual(["prefix+e"]);
    expect(getAction("addon_popup")?.id).toBe("addons.popup");
    expect(DEFAULT_CONFIG.keys?.addon_popup).toBeUndefined();
  });

  test(":addons opens the picker; :addon name opens a popup", () => {
    expect(parseCommandLine(":addons")).toMatchObject({ action: { id: "addons.picker" } });
    expect(parseCommandLine(":addon ublock")).toMatchObject({
      command: "addon",
      action: { id: "addons.popup" },
      text: "ublock",
    });
    expect(parseCommandLine(":addon")).toMatchObject({ action: { id: "addons.popup" } });
  });

  test("Tab completes add-on names after :addon", () => {
    const names = ["uBlock Origin", "Bitwarden", "aardvark"];
    const complete = (line: string) =>
      completeCommandLine(line, { args: { addon: names } }).candidates;
    expect(complete(":addon ").map((c) => c.value)).toEqual([
      "addon uBlock Origin",
      "addon Bitwarden",
      "addon aardvark",
    ]);
    const bw = complete(":addon bw");
    expect(bw.map((c) => c.value)).toEqual(["addon Bitwarden"]);
    expect(bw[0]).toMatchObject({ kind: "argument", label: "Bitwarden" });
    expect(complete(":addon zzz")).toEqual([]);
    // other commands keep completing only their word
    expect(complete(":tabnew x")).toEqual([]);
    // without names (no host), nothing
    expect(completeCommandLine(":addon b").candidates).toEqual([]);
  });
});

describe("row order and fields, whatever order AddonManager reports them in", () => {
  test("equal names go by id, also when the larger id comes first", () => {
    const ids = ["h@x", "g@x", "f@x", "e@x", "d@x", "c@x", "b@x", "a@x"];
    const items = addonItems(ids.map((id) => rec({ id, name: "Same" })));
    expect(items.map((i) => i.addonId)).toEqual([...ids].reverse());
  });

  test("the order holds whichever row the sort passes first, and a full tie compares equal", () => {
    // V8 passes the later element first, so Node's sort alone cannot tell a comparison that is
    // only right one way round; Firefox runs this under SpiderMonkey's sort. Each pair is
    // compared both ways, and a row with itself (as two records that tie on name and id).
    const sorted = [
      rec({ id: "a@x", name: "A" }),
      rec({ id: "b@x", name: "a" }),
      rec({ id: "c@x", name: "a" }),
      rec({ id: "a@x", name: "B" }),
    ];
    const sort = vi.spyOn(Array.prototype, "sort");
    let compare: ((a: AddonRecord, b: AddonRecord) => number) | undefined;
    try {
      addonItems(sorted);
      compare = sort.mock.calls[0]?.[0] as typeof compare;
    } finally {
      sort.mockRestore();
    }
    const cmp = defined(compare);
    sorted.forEach((a, i) =>
      sorted.forEach((b, j) => {
        expect(Math.sign(cmp(a, b)), `${a.name}/${a.id} vs ${b.name}/${b.id}`).toBe(
          Math.sign(i - j),
        );
      }),
    );
    expect(cmp(sorted[0]!, { ...sorted[0]! })).toBe(0);
  });

  test("names compare lower-cased: ß is not SS", () => {
    // Upper-cased, "Straße" and "Strasse" would tie and go by id (a@x first); lower-cased they
    // differ, and the collator puts "strasse" first.
    const items = addonItems([
      rec({ id: "a@x", name: "Straße" }),
      rec({ id: "b@x", name: "Strasse" }),
    ]);
    expect(items.map((i) => i.addonId)).toEqual(["b@x", "a@x"]);
  });

  test("an item is never the active one", () => {
    const items = addonItems([rec({ enabled: true }), rec({ id: "b@x", enabled: false })]);
    expect(items.map((i) => i.active)).toEqual([false, false]);
  });

  test(":addon with only spaces picks nothing", () => {
    expect(bestAddon(addonItems([rec({ name: "A b" })]), "   ")).toBeNull();
  });
});

describe("the command picker's rows (keyboard-logins behaviour 11)", () => {
  const cmd = (over: Partial<CommandRecord>): CommandRecord => ({
    addonId: "a@x",
    addon: "A",
    name: "run",
    description: "",
    shortcut: "",
    ...over,
  });
  const none = { taken: () => null };

  test("the command rows show the add-on, the description and the shortcut", () => {
    const items = commandItems(
      [
        cmd({
          addonId: "bw@x",
          addon: "Bitwarden",
          name: "autofill_login",
          shortcut: "Ctrl+Shift+L",
          description: "Auto-fill login",
        }),
        cmd({ addonId: "ub@x", addon: "uBlock Origin", name: "launch-element-zapper" }),
        cmd({
          addonId: "bw@x",
          addon: "Bitwarden",
          name: "_execute_browser_action",
          shortcut: "Ctrl+Shift+Y",
        }),
        cmd({
          addonId: "kp@x",
          addon: "keepassxc-browser",
          name: "fill_password",
          description: "Fill password",
          shortcut: "Alt+Shift+P",
        }),
      ],
      none,
    );
    // By add-on name, case-insensitively; each add-on's commands in its own order.
    expect(items).toEqual([
      {
        kind: "command",
        commandId: "bw@x/autofill_login",
        addonId: "bw@x",
        command: "autofill_login",
        display: "Auto-fill login",
        addon: "Bitwarden",
        shortcut: "Ctrl+Shift+L",
        takenBy: null,
        active: false,
      },
      {
        kind: "command",
        commandId: "bw@x/_execute_browser_action",
        addonId: "bw@x",
        command: "_execute_browser_action",
        display: "Activate toolbar button",
        addon: "Bitwarden",
        shortcut: "Ctrl+Shift+Y",
        takenBy: null,
        active: false,
      },
      {
        kind: "command",
        commandId: "kp@x/fill_password",
        addonId: "kp@x",
        command: "fill_password",
        display: "Fill password",
        addon: "keepassxc-browser",
        shortcut: "Alt+Shift+P",
        takenBy: null,
        active: false,
      },
      {
        kind: "command",
        commandId: "ub@x/launch-element-zapper",
        addonId: "ub@x",
        command: "launch-element-zapper",
        display: "launch-element-zapper",
        addon: "uBlock Origin",
        shortcut: "",
        takenBy: null,
        active: false,
      },
    ]);
    expect(items.map(commandRowText)).toEqual(["Ctrl+Shift+L", "Ctrl+Shift+Y", "Alt+Shift+P", ""]);
    expect(items.map(itemId)).toEqual(items.map((i) => i.commandId));
  });

  test("a button command without a description reads as about:addons names it", () => {
    const items = commandItems(
      [
        cmd({ name: "_execute_action" }),
        cmd({ name: "_execute_browser_action", description: "Open the vault" }),
        cmd({ name: "plain" }),
      ],
      none,
    );
    // about:addons' shortcuts view (shortcuts.ftl, shortcuts-browserAction2).
    expect(items.map((i) => i.display)).toEqual([
      "Activate toolbar button",
      "Open the vault",
      "plain",
    ]);
  });

  // test/comparator.ts: V8 cannot tell the id tie-break's mutants apart through the order.
  test("the rows' comparator gives each pair its sign, and 0 on a tie", () => {
    const cmp = comparatorOf<CommandRecord>(() => commandItems([cmd({})], none), hasKey("addonId"));
    const records = [
      cmd({ addon: "Alpha", addonId: "b@x" }),
      cmd({ addon: "beta", addonId: "a@x" }),
      cmd({ addon: "Beta", addonId: "b@x" }),
    ];
    expectOrderSigns(cmp, records, records[1]!);
  });

  test("a row carries no control or bidi character of the add-on's own text", () => {
    const [item] = commandItems(
      [
        cmd({
          addon: "Bit\u202ewarden\u0007",
          description: "Fill\u2066 login\n",
          shortcut: "Alt+Shift+\u200fL",
        }),
      ],
      { taken: (shortcut) => (shortcut === "Alt+Shift+L" ? "quit" : null) },
    );
    expect(item).toMatchObject({
      addon: "Bitwarden",
      display: "Fill login",
      shortcut: "Alt+Shift+L",
      takenBy: "quit",
    });
    // A description of nothing but such characters is none: the row reads the command's name.
    const [bare] = commandItems([cmd({ name: "go", description: "\u202e\u0000" })], none);
    expect(bare?.display).toBe("go");
  });

  test("c on an add-on with nothing to list says why, as the layer would", () => {
    expect(
      noCommandsText({
        picker: "ctrl+b e",
        name: "Plain",
        id: "plain@x",
        enabled: true,
        running: true,
      }),
    ).toBe("Plain has no commands");
    expect(
      noCommandsText({
        picker: "ctrl+b e",
        name: "Off",
        id: "off@x",
        enabled: false,
        running: false,
      }),
    ).toBe("Off is disabled (x in ctrl+b e enables it)");
    expect(
      noCommandsText({
        picker: "ctrl+b e",
        name: "Gone",
        id: "gone@x",
        enabled: true,
        running: false,
      }),
    ).toBe("Gone is not running");
    // The add-on's own name, without controls and cut to the notice's width.
    expect(
      noCommandsText({
        picker: "ctrl+b e",
        name: `B\u202e${"x".repeat(80)}`,
        id: "b@x",
        enabled: true,
        running: true,
      }),
    ).toBe(`B${"x".repeat(62)}… has no commands`);
  });

  test("an add-on whose name shows as nothing is named by its id, else as this add-on", () => {
    const blank = "\u202e\u0000";
    expect(
      noCommandsText({
        picker: "ctrl+b e",
        name: blank,
        id: "off@x",
        enabled: false,
        running: false,
      }),
    ).toBe("off@x is disabled (x in ctrl+b e enables it)");
    expect(
      noCommandsText({
        picker: "ctrl+b e",
        name: blank,
        id: "gone@x",
        enabled: true,
        running: false,
      }),
    ).toBe("gone@x is not running");
    expect(
      noCommandsText({
        picker: "ctrl+b e",
        name: blank,
        id: "\u202e",
        enabled: false,
        running: false,
      }),
    ).toBe("This add-on is disabled (x in ctrl+b e enables it)");
    expect(
      noCommandsText({ picker: "ctrl+b e", name: "", id: "", enabled: true, running: true }),
    ).toBe("This add-on has no commands");
    expect(
      noCommandsText({ picker: "ctrl+b e", name: "", id: "", enabled: true, running: false }),
    ).toBe("This add-on is not running");
  });

  test("two add-ons with one name go by id, each keeping its commands' order", () => {
    const items = commandItems(
      [
        cmd({ addonId: "b@x", addon: "Same", name: "two" }),
        cmd({ addonId: "a@x", addon: "Same", name: "z" }),
        cmd({ addonId: "b@x", addon: "Same", name: "one" }),
        cmd({ addonId: "a@x", addon: "Same", name: "y" }),
      ],
      none,
    );
    expect(items.map((i) => i.commandId)).toEqual(["a@x/z", "a@x/y", "b@x/two", "b@x/one"]);
  });

  test("a shortcut Vimma binds is marked with the action that takes it", () => {
    const keymap = compileKeymap();
    expect(shortcutTakenBy("Ctrl+Shift+Y", keymap)).toBe("downloads");
    expect(shortcutTakenBy("Ctrl+L", keymap)).toBe("focus_urlbar");
    expect(shortcutTakenBy("Alt+9", keymap)).toBe("select_last_tab");
    expect(shortcutTakenBy("Ctrl+Shift+PageDown", keymap)).toBe("move_tab_right");
    expect(shortcutTakenBy("Ctrl+B", keymap)).toBe("prefix");
    expect(shortcutTakenBy("Ctrl+Shift+L", keymap)).toBeNull();
    expect(shortcutTakenBy("", keymap)).toBeNull();
    expect(shortcutTakenBy("MediaPlayPause", keymap)).toBeNull();

    const items = commandItems(
      [
        cmd({
          addonId: "bw@x",
          addon: "Bitwarden",
          name: "_execute_action",
          shortcut: "Ctrl+Shift+Y",
        }),
        cmd({
          addonId: "bw@x",
          addon: "Bitwarden",
          name: "autofill_login",
          shortcut: "Ctrl+Shift+L",
        }),
        cmd({ addonId: "bw@x", addon: "Bitwarden", name: "generate", shortcut: "" }),
      ],
      { taken: (shortcut) => shortcutTakenBy(shortcut, keymap) },
    );
    expect(items.map((i) => i.takenBy)).toEqual(["downloads", null, null]);
    expect(items.map(commandRowText)).toEqual([
      "Ctrl+Shift+Y · key taken by Vimma: downloads",
      "Ctrl+Shift+L",
      "",
    ]);
  });

  test("a binding the user moved frees its chord, and one the user added takes it", () => {
    const keymap = compileKeymap({
      keys: { downloads: ["prefix+shift+y"], quit: ["ctrl+shift+l"] },
    });
    expect(shortcutTakenBy("Ctrl+Shift+Y", keymap)).toBeNull();
    expect(shortcutTakenBy("Ctrl+Shift+L", keymap)).toBe("quit");
  });

  test("the shortcut's keys are read as Firefox reads a manifest's", () => {
    const keymap = compileKeymap({
      keys: {
        quit: ["ctrl+!", "alt+,", "ctrl+.", "alt+shift+space", "ctrl+f2", "alt+up"],
      },
    });
    // Shift on a digit types its symbol, as Vimma's notation folds it.
    for (const s of [
      "Ctrl+Shift+1",
      "Alt+Comma",
      "Ctrl+Period",
      "Alt+Shift+Space",
      "Ctrl+F2",
      "Alt+Up",
    ]) {
      expect(shortcutTakenBy(s, keymap), s).toBe("quit");
    }
    // Ctrl and Command are both accel: ctrl here.
    expect(shortcutTakenBy("Command+Shift+Y", compileKeymap())).toBe("downloads");
  });

  test("a moved prefix takes its new chord and frees ctrl+b; a modified leader is named as such", () => {
    const keymap = compileKeymap({
      keys: { prefix: "ctrl+a", quit: ["<leader>q"] },
      modal: { leader: "alt+shift+l" },
    });
    expect(shortcutTakenBy("Ctrl+A", keymap)).toBe("prefix");
    expect(shortcutTakenBy("Ctrl+B", keymap)).toBeNull();
    expect(shortcutTakenBy("Alt+Shift+L", keymap)).toBe("leader");
  });

  test("a modifier Firefox does not know is no shortcut; shift on Comma types <", () => {
    const keymap = compileKeymap({ keys: { quit: ["ctrl+<", "meta+y"] } });
    expect(shortcutTakenBy("Super+Y", keymap)).toBeNull();
    expect(shortcutTakenBy("Ctrl+Shift+Comma", keymap)).toBe("quit");
  });

  test("on macOS Ctrl and Command are cmd, MacCtrl is ctrl", () => {
    const keymap = compileKeymap({}, { mac: true });
    expect(shortcutTakenBy("Ctrl+Shift+Y", keymap, { mac: true })).toBeNull();
    expect(shortcutTakenBy("MacCtrl+Shift+Y", keymap, { mac: true })).toBe("downloads");
    expect(shortcutTakenBy("Command+L", keymap, { mac: true })).toBe("focus_urlbar");
    expect(shortcutTakenBy("Ctrl+9", keymap, { mac: true })).toBe("select_last_tab");
  });

  test("commands of disabled, system and hidden add-ons are not listed", () => {
    const declared = new Map(
      records.map((r) => [r.id, [{ name: "go", description: `Go ${r.name}`, shortcut: "Alt+G" }]]),
    );
    const out = commandRecords(records, (id) => declared.get(id));
    // Listed (isListedAddon) and enabled: uBlock Origin and Bitwarden only.
    expect(out).toEqual([
      {
        addonId: "ublock@x",
        addon: "uBlock Origin",
        name: "go",
        description: "Go uBlock Origin",
        shortcut: "Alt+G",
      },
      {
        addonId: "bw@x",
        addon: "Bitwarden",
        name: "go",
        description: "Go Bitwarden",
        shortcut: "Alt+G",
      },
    ]);
  });

  test("a command without a description or shortcut gets empty ones; page and sidebar actions are left out", () => {
    const out = commandRecords([rec({ id: "x@x", name: "X" })], () => [
      { name: "_execute_page_action", description: "Page", shortcut: "Alt+P" },
      { name: "_execute_browser_action" },
      { name: "_execute_sidebar_action", shortcut: "Alt+S" },
      { name: "plain", description: null, shortcut: null },
    ]);
    expect(out).toEqual([
      {
        addonId: "x@x",
        addon: "X",
        name: "_execute_browser_action",
        description: "",
        shortcut: "",
      },
      { addonId: "x@x", addon: "X", name: "plain", description: "", shortcut: "" },
    ]);
    expect(commandRecords([rec({ id: "y@x" })], () => undefined)).toEqual([]);
  });

  test("a row's id is a target the layer parses back to its command, or to the button", () => {
    const items = commandItems(
      [
        cmd({ addonId: "{a1b2}", addon: "A", name: "fill/login" }),
        cmd({ addonId: "{a1b2}", addon: "A", name: "_execute_browser_action" }),
        cmd({ addonId: "{a1b2}", addon: "A", name: "_execute_action" }),
      ],
      none,
    );
    expect(items.map((i) => i.commandId)).toEqual(
      items.map((i) => addonTargetText({ id: i.addonId, command: i.command })),
    );
    expect(items.map((i) => parseAddonTarget(i.commandId))).toEqual([
      { target: { id: "{a1b2}", command: "fill/login" } },
      { target: { id: "{a1b2}", command: null } },
      { target: { id: "{a1b2}", command: null } },
    ]);
  });

  test("the commands it leaves out are those the layer refuses to run", () => {
    const out = commandRecords([rec({ id: "x@x" })], () =>
      UNSUPPORTED_COMMANDS.map((name) => ({ name })),
    );
    expect(out).toEqual([]);
  });

  test("a command whose row id the layer would refuse is left out", () => {
    const long = "c".repeat(ADDON_COMMAND_MAX + 1);
    const fits = "c".repeat(ADDON_COMMAND_MAX);
    const out = commandRecords([rec({ id: "x@x", name: "X" })], () => [
      { name: long },
      { name: "fill\u200elogin" },
      { name: "new\nline" },
      { name: fits },
    ]);
    expect(out.map((r) => r.name)).toEqual([fits]);
    for (const item of commandItems(out, none)) {
      expect(parseAddonTarget(item.commandId)).toEqual({
        target: { id: "x@x", command: fits },
      });
    }
  });

  test("the add-on filter of the command picker is the add-on picker's", () => {
    const items = commandItems(
      commandRecords([rec({ id: "bw@x", name: "Bitwarden" })], () => [{ name: "go" }]),
      none,
    );
    expect(items.map((i) => i.addon)).toEqual(
      addonItems([rec({ id: "bw@x", name: "Bitwarden" })]).map((i) => i.display),
    );
  });

  test("names that differ only in case sort by id", () => {
    const items = commandItems(
      [cmd({ addonId: "b@x", addon: "foo" }), cmd({ addonId: "a@x", addon: "Foo" })],
      none,
    );
    expect(items.map((i) => i.addonId)).toEqual(["a@x", "b@x"]);
  });

  test("spaces around a shortcut's parts are read as Firefox reads them", () => {
    expect(shortcutTakenBy(" Ctrl + Shift + Y ", compileKeymap())).toBe("downloads");
  });
});
