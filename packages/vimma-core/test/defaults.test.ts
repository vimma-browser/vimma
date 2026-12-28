import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { DEFAULT_CONFIG, formatDefaultsToml } from "../src/config/defaults.ts";
import { LOAD_RATE, OPEN_RATE } from "../src/agent/agent.ts";
import { bindingsJson } from "../src/ui/help.ts";
import { compileKeymap } from "../src/keys/keymap.ts";
import { createDispatcher } from "../src/keys/dispatcher.ts";
import { parseKey } from "../src/keys/keys.ts";
import type { Mode } from "../src/keys/modes.ts";

test("defaults.toml matches the snapshot", () => {
  expect(formatDefaultsToml()).toMatchSnapshot();
});

test("the committed defaults.toml is up to date (run npm run gen-docs)", () => {
  const committed = readFileSync(new URL("../defaults.toml", import.meta.url), "utf8");
  expect(committed).toBe(formatDefaultsToml());
});

test("the committed docs/bindings.json is up to date (run npm run gen-docs)", () => {
  // Parsed, so prettier may format the file; vimma.dev mirrors it (docs/specs/site-keys-mirror.md).
  const committed = readFileSync(new URL("../../../docs/bindings.json", import.meta.url), "utf8");
  expect(JSON.parse(committed)).toEqual(bindingsJson(compileKeymap()));
});

test("defaults.toml lists macOS's own default keys as comments under [keys] (#386)", () => {
  const toml = formatDefaultsToml();
  const keys = toml.slice(toml.indexOf("[keys]"), toml.indexOf("[modal]"));
  expect(keys).toContain('\n# history_back = ["meta+left", "meta+["]\n');
  expect(keys).toContain('\n# select_last_tab = ["meta+9"]\n');
  expect(keys).toContain('\n# focus_urlbar = ["ctrl+l", "meta+l"]\n');
  expect(keys).toContain('\nhistory_back = ["alt+left"]\n');
});

test("[mcp]'s rate defaults are the agent gate's OPEN_RATE and LOAD_RATE", () => {
  // The gate falls back to these when no config is in force, so the two must not drift
  // (vimma-mcp decision 46).
  expect(DEFAULT_CONFIG.mcp?.open_per_minute).toBe(OPEN_RATE.max);
  expect(DEFAULT_CONFIG.mcp?.load_per_minute).toBe(LOAD_RATE.max);
});

// docs/specs/keyboard-logins.md decision 14 (Delivery part 9): the login key's two defaults, so
// that it works with the caret already in a login field, where gl types text.
test("login_fill is gl in normal mode and prefix+s in every mode", () => {
  expect(DEFAULT_CONFIG.keys?.login_fill).toEqual(["prefix+s"]);
  expect(DEFAULT_CONFIG.modal?.normal).toMatchObject({ gl: "login.fill" });
  const keymap = compileKeymap();
  expect([...keymap.bindingsFor("login_fill")].sort()).toEqual(["gl", "prefix+s"]);
  const d = createDispatcher(keymap);
  const press = (mode: Mode, keys: string) =>
    keys
      .split(" ")
      .map((k) => d.dispatch(mode, parseKey(k)))
      .at(-1);
  expect(press("normal", "g l")).toEqual({ kind: "action", action: { id: "login.fill" } });
  for (const mode of ["normal", "insert", "visual", "hint"] as const) {
    expect(press(mode, "ctrl+b s"), mode).toEqual({
      kind: "action",
      action: { id: "login.fill" },
    });
  }
  // In insert mode gl is text for the field.
  expect(press("insert", "g")).not.toEqual({ kind: "action", action: { id: "login.fill" } });
  expect(press("insert", "l")).not.toEqual({ kind: "action", action: { id: "login.fill" } });
  // addon_commands keeps no default key (behaviour 11).
  expect(keymap.bindingsFor("addon_commands")).toEqual([]);
});

// docs/specs/zoom-next-pane.md behaviour 13, design decision 11.
test("zoom_next is prefix+shift+z and zoom_previous has no default key", () => {
  expect(DEFAULT_CONFIG.keys?.zoom_next).toEqual(["prefix+shift+z"]);
  const keymap = compileKeymap();
  expect([...keymap.bindingsFor("zoom_previous")]).toEqual([]);
  const d = createDispatcher(keymap);
  d.dispatch("normal", parseKey("ctrl+b"));
  expect(d.dispatch("normal", parseKey("shift+z"))).toEqual({
    kind: "action",
    action: { id: "pane.zoom_next" },
  });
});

// The arrow keys move in the side and bookmarks panels as j and k do, as in the PDF outline.
test("the down and up arrows move the panel's selection, beside j and k", () => {
  expect(DEFAULT_CONFIG.modal?.panel).toMatchObject({
    j: "panel.down",
    "<Down>": "panel.down",
    k: "panel.up",
    "<Up>": "panel.up",
  });
  const d = createDispatcher(compileKeymap());
  expect(d.dispatch("panel", parseKey("down"))).toEqual({
    kind: "action",
    action: { id: "panel.down" },
  });
  expect(d.dispatch("panel", parseKey("up"))).toEqual({
    kind: "action",
    action: { id: "panel.up" },
  });
});
