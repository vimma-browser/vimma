// defaults.ts at its edges (spec m5-config-load, the config reference): the platform's default
// keys, the tables configTables names (the config reference and gen-docs look them up by name),
// and the brief keymap the reference page shows.
import { describe, expect, test } from "vitest";
import { MAC_KEYS, configTables, defaultKeys } from "../src/config/defaults.ts";

describe("defaultKeys", () => {
  test("without options it is Linux's, without macOS's keys", () => {
    const linux = defaultKeys();
    expect(linux).toBe(defaultKeys({ mac: false }));
    const [name, mac] = Object.entries(MAC_KEYS)[0] ?? [];
    expect(name).toBeDefined();
    expect(linux[name as string]).not.toEqual(mac);
    expect(defaultKeys({ mac: true })[name as string]).toEqual(mac);
  });
});

describe("configTables", () => {
  test("names each table as config.toml writes its header", () => {
    expect(configTables().map((t) => t.name)).toEqual([
      "keys",
      "modal",
      "unbind",
      "commands",
      "firefox",
      "workspaces",
      "theme",
      "theme.colors",
      "panes",
      "bookmarks",
      "panel",
      "scroll",
      "private",
      "ui",
      "statusbar",
      "downloads",
      "files",
      "tabs",
      "passwords",
      "addons.keys",
      "updates",
      "mcp",
      "agent",
      "sites",
      "routes",
      "routing",
      "search",
    ]);
  });

  test("brief: [keys] shows the prefix and one action, [modal] one default and one example", () => {
    const tables = new Map(configTables({ brief: true }).map((t) => [t.name, t.lines]));
    const keys = tables.get("keys") ?? [];
    expect(keys[0]).toBe("[keys]");
    expect(keys.slice(1).map((l) => l.split(" = ")[0])).toEqual(["prefix", "new_tab"]);
    expect(keys[2]).toMatch(/# an action's keys, in place of its defaults; ctrl\+b \? lists all$/);
    const modal = tables.get("modal") ?? [];
    const headers = modal.filter((l) => l.startsWith("[modal."));
    expect(headers).toEqual(["[modal.normal]"]);
    const normal = modal.slice(modal.indexOf("[modal.normal]") + 1);
    expect(normal).toHaveLength(2);
    expect(normal[0]).toMatch(/^"gt" = "tab\.next" +# a default: g t goes to the next tab$/);
    expect(normal[1]).toMatch(/^# "<leader>ff" = "goto\.picker" +# one of yours/);
  });

  test("in full, [keys] lists every action and [modal] every mode", () => {
    const tables = new Map(configTables().map((t) => [t.name, t.lines]));
    const keys = tables.get("keys") ?? [];
    expect(keys).toContain('new_tab = ["prefix+c", "ctrl+t"]');
    expect(keys.some((l) => l.startsWith("# Each action's keys"))).toBe(true);
    const modal = tables.get("modal") ?? [];
    expect(modal.filter((l) => l.startsWith("[modal.")).length).toBeGreaterThan(5);
  });
});
