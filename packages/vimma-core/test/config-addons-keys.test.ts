// docs/specs/keyboard-logins.md behaviour 12, decisions 10 and 18: `[addons.keys]` in config.toml,
// checked when the file loads (docs/security/08-config-toml.md F13).
import { describe, expect, test } from "vitest";
import { configTables, formatConfigTemplate, formatDefaultsToml } from "../src/config/defaults.mjs";
import { parseConfig } from "../src/config/config.mjs";

const toml = (...lines: string[]) => lines.join("\n") + "\n";
const UBLOCK = "uBlock0@raymondhill.net";
const KEEPASS = "keepassxc-browser@keepassxc.org";

describe("[addons.keys]", () => {
  test("a file with [addons.keys] applies, and its keymap has the entries", () => {
    const r = parseConfig(
      toml(
        "[addons.keys]",
        `"${UBLOCK}" = ["<leader>u"]`,
        `"${KEEPASS}/show_password_generator" = ["prefix+shift+g"]`,
      ),
    );
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.keymap?.addonKeys()).toEqual([
      {
        name: `addon:${UBLOCK}`,
        target: { id: UBLOCK, command: null },
        description: `Open the popup of ${UBLOCK}`,
        bindings: ["space u"],
      },
      {
        name: `addon:${KEEPASS}/show_password_generator`,
        target: { id: KEEPASS, command: "show_password_generator" },
        description: `Run show_password_generator of ${KEEPASS}`,
        bindings: ["ctrl+b shift+g"],
      },
    ]);
  });

  test("a key already bound is named with the binding at its line, and the rest applies", () => {
    const r = parseConfig(
      toml(
        "[ui]",
        'toolbar = "shown"',
        "",
        "[addons.keys]",
        `"${UBLOCK}" = ["prefix+c", "<leader>u"]`,
      ),
    );
    expect(r.errors).toEqual([]);
    expect(r.config?.ui.toolbar).toBe("shown");
    expect(r.warnings).toEqual([
      {
        line: 5,
        path: `addons.keys.${JSON.stringify(UBLOCK)}[0]`,
        message: '"prefix+c" is already bound to new_tab',
      },
    ]);
    expect(r.keymap?.addonKeys()[0]?.bindings).toEqual(["space u"]);
  });

  test("the conflict names the action as the file writes it", () => {
    const r = parseConfig(
      toml(
        "[keys]",
        'prev_workspace = ["ctrl+alt+p"]',
        "[addons.keys]",
        `"${UBLOCK}" = "ctrl+alt+p"`,
      ),
    );
    expect(r.warnings.map((w) => w.message)).toEqual([
      '"ctrl+alt+p" is already bound to prev_workspace',
    ]);
  });

  test("a key parseAddonTarget refuses is an error at its line, and the file is not applied", () => {
    const r = parseConfig(
      toml("[addons.keys]", `"${UBLOCK}/_execute_sidebar_action" = "ctrl+alt+9"`),
    );
    expect(r.config).toBeNull();
    expect(r.errors).toEqual([
      {
        line: 2,
        path: `addons.keys.${JSON.stringify(`${UBLOCK}/_execute_sidebar_action`)}`,
        message: "_execute_sidebar_action: page actions and sidebars are not run from Vimma",
      },
    ]);
  });

  test("a bad binding is an error at its key, and the file is not applied", () => {
    const r = parseConfig(toml("[addons.keys]", `"${UBLOCK}" = ["ctrl+alt+9", 3]`));
    expect(r.config).toBeNull();
    expect(r.errors).toEqual([
      {
        line: 2,
        path: `addons.keys.${JSON.stringify(UBLOCK)}`,
        message: "expected a key string or a list of key strings",
      },
    ]);
  });

  test("[addons] holds only keys, a table", () => {
    expect(parseConfig(toml("addons = 1")).errors).toEqual([
      { line: 1, path: "addons", message: "expected a table, got an integer" },
    ]);
    expect(parseConfig(toml("[addons]", "keys = 1")).errors).toEqual([
      { line: 2, path: "addons.keys", message: "expected a table, got an integer" },
    ]);
    // A near miss is a typo; another name may be a newer build's key, left out (#1474).
    expect(parseConfig(toml("[addons.key]", `"${UBLOCK}" = "ctrl+alt+9"`)).errors).toEqual([
      { line: 1, path: "addons.key", message: 'unknown key "key"', suggestion: "keys" },
    ]);
    const newer = parseConfig(toml("[addons]", "sync = true"));
    expect(newer.errors).toEqual([]);
    expect(newer.warnings).toEqual([
      { line: 2, path: "addons.sync", message: 'unknown key "sync"; skipped' },
    ]);
  });

  test("an error in [addons.keys] does not stop the [keys] checks, nor the reverse", () => {
    const r = parseConfig(toml("[keys]", 'new_tabb = "ctrl+alt+9"', "[addons]", "keys = 1"));
    expect(r.errors.map((e) => e.path)).toEqual(["addons.keys"]);
  });

  test("defaults.toml and the :config template show [addons.keys] as a commented example", () => {
    // docs/specs/keyboard-logins.md Delivery part 9: the table is documented once the feature is
    // on, commented out, since no default binds a key to an add-on.
    for (const text of [formatDefaultsToml(), formatConfigTemplate()]) {
      expect(text).toMatch(/^# \[addons\.keys\]$/m);
      expect(text).toMatch(/^# "uBlock0@raymondhill\.net" = \["<leader>u"\] +# /m);
      expect(text).not.toMatch(/^\[addons/m);
    }
    expect(configTables().map((t) => t.name)).toContain("addons.keys");
  });
});
