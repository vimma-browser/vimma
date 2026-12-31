import { describe, test, expect } from "vitest";
import { compileKeymap } from "../src/keys/keymap.ts";
import {
  bindingTable,
  bindingsJson,
  filterBindings,
  KEY_FILTER_MARK,
  keyLegend,
  searchBindings,
  defaultsOffText,
  renderHelpText,
} from "../src/ui/help.ts";
import { MODES } from "../src/keys/modes.ts";
import { ACTIONS } from "../src/keys/actions.ts";
import { DEFAULT_CONFIG } from "../src/config/defaults.ts";

const DEFAULT_KEYS = DEFAULT_CONFIG.keys;
if (!DEFAULT_KEYS) throw new Error("the defaults have no [keys]");
/** [keys] lists that drop every default leader binding, so no binding uses the leader. */
const NO_LEADER_KEYS = Object.fromEntries(
  Object.entries(DEFAULT_KEYS)
    .filter(([, v]) => [v].flat().some((b) => /<leader>/i.test(b)))
    .map(([k, v]) => [k, [v].flat().filter((b) => !/<leader>/i.test(b))]),
);

describe("help table", () => {
  test("has one row per action in ACTIONS order", () => {
    const rows = bindingTable(compileKeymap());
    expect(rows.map((r) => r.name)).toEqual(ACTIONS.map((a) => a.name));
  });

  test("shows the keys a user presses, not config notation", () => {
    // An explicit sidebar list, so the leader binding does not hang on the defaults.
    const km = compileKeymap({ keys: { toggle_sidebar: ["prefix+b", "<leader>n"] } });
    const rows = bindingTable(km);
    const keys = (name: string) => rows.find((r) => r.name === name)?.bindings;
    expect(keys("show_keybinds")).toContain("ctrl+b ?");
    expect(keys("toggle_sidebar")).toEqual(["ctrl+b b", "space n"]);
    expect(keys("close_tab")).toEqual(["ctrl+b shift+x", "ctrl+f4", "x"]);
    expect(keys("focus_pane_left")).toEqual(["ctrl+b h", "ctrl+w h"]);
    for (const r of rows) {
      for (const b of r.bindings) expect(b, r.name).not.toMatch(/prefix|<leader>|<[a-z]/i);
    }
  });

  test("mode-scoped bindings keep their mode", () => {
    const rows = bindingTable(compileKeymap());
    const all = rows.flatMap((r) => r.bindings);
    expect(all).toContain("esc [panel]");
    expect(all).toContain("enter [resize]");
    expect(all).toContain("< [resize]");
  });

  test("follows a remapped prefix and leader", () => {
    const km = compileKeymap({
      keys: { prefix: "ctrl+a", toggle_sidebar: ["prefix+b", "<leader>n"] },
      modal: { leader: "," },
    });
    const row = bindingTable(km).find((r) => r.name === "toggle_sidebar");
    expect(row?.bindings).toEqual(["ctrl+a b", ", n"]);
  });

  test("the legend always names the prefix", () => {
    expect(keyLegend(compileKeymap())).toMatch(/^prefix = ctrl\+b\b/);
    expect(keyLegend(compileKeymap({ keys: { prefix: "ctrl+a" } }))).toMatch(/^prefix = ctrl\+a\b/);
  });

  test("the legend leaves the leader out when nothing is bound to it", () => {
    const km = compileKeymap({ keys: NO_LEADER_KEYS });
    expect(ACTIONS.flatMap((a) => km.bindingsFor(a.name)).join(" ")).not.toMatch(/<leader>/i);
    expect(keyLegend(km)).toBe("prefix = ctrl+b");
  });

  test("the legend leaves the leader out when its only binding is unbound", () => {
    const km = compileKeymap({
      modal: { normal: { "<leader>ff": "goto.picker" } },
      keys: NO_LEADER_KEYS,
      unbind: { normal: ["<leader>ff"] },
    });
    expect(keyLegend(km)).toBe("prefix = ctrl+b");
  });

  test("the legend names the leader once a user binds a key to it", () => {
    const km = compileKeymap({
      keys: { ...NO_LEADER_KEYS, prefix: "ctrl+a" },
      modal: { leader: ",", normal: { "<leader>ff": "goto.picker" } },
    });
    expect(keyLegend(km)).toBe("prefix = ctrl+a · leader = ,");
    expect(bindingTable(km).find((r) => r.name === "goto_picker")?.bindings).toContain(", ff");
  });

  test("marks user overrides", () => {
    const rows = bindingTable(compileKeymap({ keys: { new_tab: ["ctrl+alt+c"] } }));
    expect(rows.find((r) => r.name === "new_tab")).toMatchObject({
      overridden: true,
      bindings: ["ctrl+alt+c", "t"],
    });
  });

  test("filter matches name, description and binding, case-insensitively", () => {
    const rows = bindingTable(compileKeymap());
    expect(filterBindings(rows, "RENAME").map((r) => r.name)).toEqual(
      expect.arrayContaining(["rename_tab", "rename_workspace"]),
    );
    expect(filterBindings(rows, "ctrl+b ?").map((r) => r.name)).toContain("show_keybinds");
    expect(filterBindings(rows, "ctrl+b b").map((r) => r.name)).toContain("toggle_sidebar");
    expect(filterBindings(rows, "sidebar").map((r) => r.name)).toContain("toggle_sidebar");
    expect(filterBindings(rows, "")).toHaveLength(rows.length);
    expect(filterBindings(rows, "zzzz")).toEqual([]);
  });

  test("a filter for record or api finds recording a site's requests (#1716)", () => {
    const rows = bindingTable(compileKeymap());
    for (const query of ["record", "api"]) {
      expect(filterBindings(rows, query).map((r) => r.name)).toContain("api_record");
    }
    expect(rows.find((r) => r.name === "api_record")?.description).toContain(":api record");
  });

  test("help text for defaults matches the snapshot", () => {
    expect(renderHelpText(bindingTable(compileKeymap()))).toMatchSnapshot();
  });

  test("help text for the macOS defaults matches the snapshot (#386)", () => {
    expect(renderHelpText(bindingTable(compileKeymap({}, { mac: true })))).toMatchSnapshot();
  });

  // docs/specs/unbind-all.md behaviour 10.
  test("the help model marks kept keys, says the defaults are off, and stars only the user's actions", () => {
    const km = compileKeymap({
      unbind: { all: true },
      keys: { new_tab: ["ctrl+t"] },
      modal: { insert: { "<C-c>": "mode.normal" } },
    });
    const rows = bindingTable(km);
    const row = (name: string) => rows.find((r) => r.name === name);
    expect(row("normal_mode")?.bindings).toEqual([
      "ctrl+c [insert]",
      "esc [visual] (kept)",
      "esc [element] (kept)",
    ]);
    expect(row("command_line")?.bindings).toEqual([": (kept)"]);
    expect(row("new_tab")).toMatchObject({ overridden: true, bindings: ["ctrl+t"] });
    expect(row("scroll_down")).toMatchObject({ overridden: false, bindings: [] });
    expect(row("command_line")?.overridden).toBe(false);
    expect(renderHelpText(rows)).toMatch(/^ {2}scroll_down +\(unbound\)/m);
    expect(defaultsOffText(km)).toBe("default keys are off ([unbind] all)");
    expect(defaultsOffText(compileKeymap({ unbind: { normal: "all", pdf: "all" } }))).toBe(
      "default keys are off in normal mode and the PDF viewer ([unbind])",
    );
    expect(defaultsOffText(compileKeymap({ unbind: { visual: "all" } }))).toBe(
      "default keys are off in visual mode ([unbind])",
    );
    expect(defaultsOffText(compileKeymap())).toBeNull();
  });

  test("help text marks overrides with an asterisk", () => {
    const txt = renderHelpText(bindingTable(compileKeymap({ keys: { new_tab: ["ctrl+alt+c"] } })));
    expect(txt).toMatch(/\* new_tab/);
  });
});

describe("bindingsJson (docs/bindings.json, mirrored by vimma.dev)", () => {
  test("groups and actions keep ACTIONS order, one entry per action", () => {
    const data = bindingsJson(compileKeymap());
    expect(data.version).toBe(1);
    expect(data.groups.flatMap((g) => g.actions.map((a) => a.name))).toEqual(
      ACTIONS.map((a) => a.name),
    );
    expect(data.groups.map((g) => g.name)).toEqual([...new Set(ACTIONS.map((a) => a.group))]);
    const help = ACTIONS.find((a) => a.name === "help_close");
    const row = data.groups.flatMap((g) => g.actions).find((a) => a.name === "help_close");
    expect(row?.description).toBe(help?.description);
  });

  test("keys are the overlay's, with the mode split off and chords split on spaces", () => {
    const km = compileKeymap();
    const data = bindingsJson(km);
    const table = bindingTable(km);
    for (const a of data.groups.flatMap((g) => g.actions)) {
      const shown = a.keys.map((k) => (k.mode ? `${k.keys} [${k.mode}]` : k.keys));
      expect(shown, a.name).toEqual(table.find((r) => r.name === a.name)?.bindings);
      for (const k of a.keys) {
        expect(k.chords).toEqual(k.keys.split(" "));
        if (k.mode) expect([...MODES, "pdf"]).toContain(k.mode);
      }
    }
    const keysOf = (name: string) =>
      data.groups.flatMap((g) => g.actions).find((a) => a.name === name)?.keys;
    expect(keysOf("help_close")).toContainEqual({ keys: "esc", chords: ["esc"], mode: "help" });
    // The PDF viewer's bindings carry their context like a mode (docs/specs/pdf-mode.md).
    expect(keysOf("pdf_next_page")).toEqual([{ keys: "J", chords: ["J"], mode: "pdf" }]);
    expect(keysOf("rename_tab")).toEqual([
      { keys: "ctrl+b shift+t", chords: ["ctrl+b", "shift+t"] },
    ]);
  });

  test("names the prefix, the legend and the modes", () => {
    const data = bindingsJson(compileKeymap({ keys: { prefix: "ctrl+a" } }));
    expect(data.prefix).toBe("ctrl+a");
    expect(data.legend).toMatch(/^prefix = ctrl\+a\b/);
    expect(data.modes).toEqual([...MODES, "pdf"]);
    const all = data.groups.flatMap((g) => g.actions).flatMap((a) => a.keys);
    expect(all.map((k) => k.keys)).toContain("ctrl+a ?");
  });
});

// docs/specs/firefox-keys.md decisions 3 and 7.
describe("Firefox's keys in the overlay", () => {
  const rows = bindingTable(compileKeymap());
  const row = (name: string) => rows.find((r) => r.name === name);

  test("Browser comes after Page, Developer tools after it", () => {
    const groups = [...new Set(rows.map((r) => r.group))];
    expect(groups.indexOf("Browser")).toBe(groups.indexOf("Page") + 1);
    expect(groups.indexOf("Developer tools")).toBe(groups.indexOf("Browser") + 1);
  });

  test("restore_tab is a Tabs action now, on ctrl+shift+t in every mode", () => {
    expect(row("restore_tab")).toMatchObject({ group: "Tabs", bindings: ["ctrl+shift+t"] });
  });

  test("Go back lists H, ctrl+o, alt+left and ctrl+[", () => {
    expect(row("history_back")?.bindings).toEqual(["alt+left", "H", "ctrl+o", "ctrl+["]);
    expect(row("history_forward")?.bindings).toEqual(["alt+right", "L", "ctrl+i", "ctrl+]"]);
  });

  test("the tab keys list Firefox's", () => {
    expect(row("new_tab")?.bindings).toEqual(["ctrl+b c", "ctrl+t", "t"]);
    expect(row("next_tab")?.bindings).toEqual(["ctrl+tab", "ctrl+pagedown", "gt"]);
    expect(row("select_tab_1")?.bindings).toEqual(["alt+1"]);
    expect(row("select_tab_9")?.bindings).toEqual([]);
    expect(row("select_last_tab")).toMatchObject({ group: "Tabs", bindings: ["alt+9"] });
  });

  test("the view keys are the prefix's n, p and digits (docs/specs/next-view.md decision 11)", () => {
    expect(row("next_view")).toMatchObject({ group: "Tabs", bindings: ["ctrl+b n"] });
    expect(row("previous_view")?.bindings).toEqual(["ctrl+b p"]);
    expect(row("select_view_1")?.bindings).toEqual(["ctrl+b 1"]);
    expect(row("select_view_9")?.bindings).toEqual(["ctrl+b 9"]);
  });

  test("tab 9's row says how to reach tab 10 and above, with the live count key (#1302)", () => {
    expect(row("select_tab_9")?.description).toBe(
      "Jump to tab 9 in this workspace; tab 10 and above: {N}gt or :tab N",
    );
    const remapped = (config: Parameters<typeof compileKeymap>[0]) =>
      bindingTable(compileKeymap(config)).find((r) => r.name === "select_tab_9")?.description;
    expect(remapped({ modal: { normal: { "]t": "tab.next" } }, unbind: { normal: ["gt"] } })).toBe(
      "Jump to tab 9 in this workspace; tab 10 and above: {N}]t or :tab N",
    );
    expect(remapped({ unbind: { normal: ["gt"] } })).toBe(
      "Jump to tab 9 in this workspace; tab 10 and above: :tab N",
    );
    expect(row("select_tab_8")?.description).toBe("Jump to tab 8 in this workspace");
  });

  test("the developer tools keys are Firefox's own", () => {
    expect(row("devtools")).toMatchObject({
      group: "Developer tools",
      bindings: ["ctrl+shift+i", "f12"],
    });
    expect(row("devtools_style_editor")?.bindings).toEqual(["shift+f7"]);
  });

  test("the goto picker is tab search, on ctrl+b g, ctrl+shift+a and b (docs/specs/tab-search.md)", () => {
    expect(row("goto_picker")).toMatchObject({
      group: "Navigation",
      bindings: ["ctrl+b g", "ctrl+shift+a", "b"],
      description: "Tab search: every tab, every window, recently closed",
    });
    expect(row("tab_search")).toBeUndefined();
  });

  test("stop_loading is normal-mode esc", () => {
    expect(row("stop_loading")).toMatchObject({ group: "Browser", bindings: ["esc"] });
  });
});

describe("the Commands and Firefox (on in config.toml) groups", () => {
  test("a : binding is a row of Commands, its line the description", () => {
    const km = compileKeymap({ modal: { normal: { "<C-S-y>": ":firefox Tools:Downloads" } } });
    const rows = bindingTable(km).filter((r) => r.group === "Commands");
    expect(rows).toEqual([
      expect.objectContaining({
        description: ":firefox Tools:Downloads",
        bindings: ["ctrl+shift+y"],
        runnable: true,
      }),
    ]);
  });

  test("Firefox keys that are on come from the host, after every action", () => {
    const rows = bindingTable(compileKeymap(), {
      firefox: [{ chord: "ctrl+j", id: "key_search2", label: "Search" }],
    });
    expect(rows.at(-1)).toMatchObject({
      group: "Firefox (on in config.toml)",
      name: "key_search2",
      description: "Search",
      bindings: ["ctrl+j"],
    });
  });

  test("both groups are empty, so not shown, with the defaults", () => {
    const groups = new Set(bindingTable(compileKeymap()).map((r) => r.group));
    expect(groups.has("Commands")).toBe(false);
    expect(groups.has("Firefox (on in config.toml)")).toBe(false);
  });
});

describe("rows the host adds, and keys that only look like a mode", () => {
  test("a : binding's row runs cmdline.run, is never an override, and greys out without it", () => {
    const km = compileKeymap({ modal: { normal: { "<C-S-y>": ":firefox Tools:Downloads" } } });
    const commands = (runnable?: ReadonlySet<string>) =>
      bindingTable(km, { ...(runnable ? { runnable } : {}) }).filter((r) => r.group === "Commands");
    expect(commands(new Set(["cmdline.run"]))).toEqual([
      expect.objectContaining({ id: "cmdline.run", overridden: false, runnable: true }),
    ]);
    expect(commands(new Set())).toEqual([expect.objectContaining({ runnable: false })]);
  });

  test("a Firefox key that is on is runnable and not an override, whatever the host runs", () => {
    const rows = bindingTable(compileKeymap(), {
      runnable: new Set(),
      firefox: [{ chord: "ctrl+j", id: "key_search2", label: "Search" }],
    });
    expect(rows.at(-1)).toMatchObject({ id: "key_search2", overridden: false, runnable: true });
  });

  test("bindings.json gives a key no mode unless its last word is a mode", () => {
    const km = compileKeymap({
      modal: { normal: { "<leader>[x]": "goto.picker", "<leader>[help]x": "goto.picker" } },
    });
    const keys = bindingsJson(km)
      .groups.flatMap((g) => g.actions)
      .find((a) => a.name === "goto_picker")?.keys;
    expect(keys?.slice(-2)).toStrictEqual([
      { keys: "space [x]", chords: ["space", "[x]"] },
      { keys: "space [help]x", chords: ["space", "[help]x"] },
    ]);
    // No mode key at all on a binding without one, not one set to undefined.
    expect(keys?.[0]).toStrictEqual({ keys: "ctrl+b g", chords: ["ctrl+b", "g"] });
  });

  test("the filter ignores spaces around the query", () => {
    const rows = bindingTable(compileKeymap());
    expect(filterBindings(rows, "  RENAME_TAB  ").map((r) => r.name)).toEqual(["rename_tab"]);
  });
});

// docs/specs/keyboard-logins.md behaviour 12: ctrl+b ? lists the [addons.keys] bindings in the
// Add-ons group, each as a row of addons.run.
describe("the [addons.keys] rows", () => {
  const UBLOCK = "uBlock0@raymondhill.net";
  const KEEPASS = "keepassxc-browser@keepassxc.org";
  const km = compileKeymap({
    addons: {
      keys: {
        [UBLOCK]: ["<leader>u"],
        [`${KEEPASS}/show_password_generator`]: ["prefix+shift+g", "ctrl+alt+9"],
      },
    },
  });

  test("ctrl+b ? lists the [addons.keys] bindings", () => {
    const rows = bindingTable(km);
    const addons = rows.filter((r) => r.group === "Add-ons");
    expect(addons.map((r) => r.name)).toEqual([
      ...ACTIONS.filter((a) => a.group === "Add-ons").map((a) => a.name),
      `addon:${UBLOCK}`,
      `addon:${KEEPASS}/show_password_generator`,
    ]);
    expect(addons.slice(-2)).toEqual([
      {
        id: "addons.run",
        name: `addon:${UBLOCK}`,
        group: "Add-ons",
        description: `Open the popup of ${UBLOCK}`,
        bindings: ["space u"],
        overridden: false,
        runnable: true,
      },
      {
        id: "addons.run",
        name: `addon:${KEEPASS}/show_password_generator`,
        group: "Add-ons",
        description: `Run show_password_generator of ${KEEPASS}`,
        bindings: ["ctrl+b shift+g", "ctrl+alt+9"],
        overridden: false,
        runnable: true,
      },
    ]);
    // The rows sit in the Add-ons group, so the group is listed once.
    const groups = rows.map((r) => r.group).filter((g, i, all) => g !== all[i - 1]);
    expect(groups.filter((g) => g === "Add-ons")).toHaveLength(1);
  });

  test("a row greys out when the host does not run addons.run", () => {
    const rows = bindingTable(km, { runnable: new Set(["addons.picker"]) });
    expect(rows.filter((r) => r.id === "addons.run").map((r) => r.runnable)).toEqual([
      false,
      false,
    ]);
  });

  test("the defaults have no [addons.keys] rows", () => {
    expect(bindingTable(compileKeymap()).some((r) => r.id === "addons.run")).toBe(false);
  });

  test("the text listing and the filter find a row by its add-on", () => {
    const rows = bindingTable(km);
    expect(filterBindings(rows, "keepassxc").map((r) => r.name)).toEqual([
      `addon:${KEEPASS}/show_password_generator`,
    ]);
    expect(renderHelpText(rows)).toContain(`Open the popup of ${UBLOCK}`);
  });
});

// docs/specs/m0-help-overlay.md, "Looking a key up": the filter reads its text as a key too.
describe("looking a key up", () => {
  const rows = bindingTable(compileKeymap());
  const exact = (query: string, km = compileKeymap()) =>
    searchBindings(bindingTable(km), query, km).exact.map((m) => [m.row.name, m.keys]);

  test("rows bound to exactly the key come first, before rows that only mention it", () => {
    const names = filterBindings(rows, "p", compileKeymap()).map((r) => r.name);
    expect(names[0]).toBe("open_clipboard");
    // The substring matches still follow: ctrl+b p and every description with a p.
    expect(names).toContain("previous_tab");
    expect(names.length).toBeGreaterThan(20);
    expect(exact("p")).toEqual([["open_clipboard", ["p"]]]);
  });

  test("a key match is case-sensitive: P is another key", () => {
    expect(exact("P")).toEqual([["open_clipboard_tab", ["P"]]]);
  });

  test("a key sequence, a prefix chord and Vim notation all match", () => {
    expect(exact("gg").map(([name]) => name)).toEqual(
      expect.arrayContaining(["scroll_top", "caret_top", "panel_first", "pdf_first_page"]),
    );
    expect(exact("ctrl+b c")).toEqual([["new_tab", ["ctrl+b c"]]]);
    expect(exact("prefix+c")).toEqual([["new_tab", ["ctrl+b c"]]]);
    expect(exact("<C-d>")).toContainEqual(["scroll_half_down", ["ctrl+d"]]);
    expect(exact("<C-d>")).toContainEqual(["panel_half_down", ["ctrl+d [panel]"]]);
    const km = compileKeymap({ keys: { toggle_sidebar: ["prefix+b", "<leader>n"] } });
    expect(exact("space n", km)).toEqual([["toggle_sidebar", ["space n"]]]);
    expect(exact("<leader>n", km)).toEqual([["toggle_sidebar", ["space n"]]]);
  });

  test("a mode-specific binding keeps its mode", () => {
    expect(exact("v")).toEqual(
      expect.arrayContaining([
        ["copy_mode_select", ["v"]],
        ["toggle_selection", ["v [visual]"]],
        ["element_visual", ["v [element]"]],
      ]),
    );
    expect(exact("ctrl+b [")).toEqual([["copy_mode", ["ctrl+b ["]]]);
  });

  test("key: lists only the rows bound to the key, in every mode", () => {
    expect(KEY_FILTER_MARK).toBe("key:");
    const only = searchBindings(rows, "key:p", compileKeymap());
    expect(only.keyOnly).toBe(true);
    expect(only.others).toEqual([]);
    expect(filterBindings(rows, "key:p", compileKeymap()).map((r) => r.name)).toEqual([
      "open_clipboard",
    ]);
    expect(filterBindings(rows, " key: G ", compileKeymap()).map((r) => r.name)).toEqual(
      expect.arrayContaining(["scroll_bottom", "caret_bottom", "panel_last", "index_last"]),
    );
    // Text that is no key finds nothing, rather than every row.
    expect(filterBindings(rows, "key:<nope>", compileKeymap())).toEqual([]);
    // key: alone, while the key is still to come, filters nothing yet.
    expect(filterBindings(rows, "key:", compileKeymap())).toHaveLength(rows.length);
  });

  test("a key's name that is also a word is a key only under key:", () => {
    const tab = searchBindings(rows, "tab", compileKeymap());
    expect(tab.exact).toEqual([]);
    expect(tab.others.map((r) => r.name)).toContain("next_tab");
    expect(exact("key:tab").length).toBeGreaterThan(0);
    expect(exact("key:esc")).toContainEqual(["help_close", ["esc [help]"]]);
    expect(exact("esc")).toEqual([]);
    // A sequence or a chord with a named key is no plain word: still a key.
    expect(exact("ctrl+b space").length + exact("ctrl+d").length).toBeGreaterThan(0);
  });

  test("a word that is no binding matches as text only", () => {
    const found = searchBindings(rows, "rename", compileKeymap());
    expect(found.exact).toEqual([]);
    expect(found.others.map((r) => r.name)).toContain("rename_tab");
  });
});
