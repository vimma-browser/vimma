// Every mode keeps a way out (docs/specs/unbind-all.md behaviours 4 and 6): a config that
// removes the last key leaving a mode, or the last key opening `:` or the key list from normal
// mode, is an error at the line that removes it, and the same line loads once another key is bound.
import { describe, test, expect } from "vitest";
import { compileKeymap, KeymapError } from "../src/keys/keymap.ts";
import { parseConfig } from "../src/config/config.ts";
import type { UserConfig } from "../src/config/defaults.ts";
import type { Mode } from "../src/keys/modes.ts";

/** The error compileKeymap throws for `user`, as path and message. */
function refusal(user: UserConfig) {
  try {
    compileKeymap(user);
  } catch (e) {
    if (!(e instanceof KeymapError)) throw e;
    return { path: e.path, message: e.detail };
  }
  return null;
}

/** The action a mode's trie runs for one key. */
const runs = (user: UserConfig, mode: Mode, key: string) =>
  compileKeymap(user).trie(mode).children.get(key)?.action?.name;

describe("compileKeymap: a way out of each mode", () => {
  test("the default keymap and the mac one have every way out", () => {
    expect(() => compileKeymap({})).not.toThrow();
    expect(() => compileKeymap({}, { mac: true })).not.toThrow();
  });

  // One row per way out (behaviour 4), each removed by [unbind].
  const rows: [string, string, string, string][] = [
    ["insert", "<Esc>", "normal_mode", "leaves insert mode"],
    ["visual", "<Esc>", "normal_mode", "leaves visual mode"],
    ["element", "<Esc>", "normal_mode", "leaves element mode"],
    ["command", "<Esc>", "command_cancel", "leaves command mode"],
    ["hint", "<Esc>", "hint_cancel", "leaves hint mode"],
    ["panel", "<Esc>", "panel_close", "leaves panel mode"],
    ["normal", ":", "command_line", "opens the command line in normal mode"],
  ];
  for (const [mode, key, name, does] of rows) {
    test(`unbinding ${key} in ${mode} mode is an error that names ${name} and the fix`, () => {
      expect(refusal({ unbind: { [mode]: [key] } })).toEqual({
        path: `unbind.${mode}[0]`,
        message: `${key} is the only key that ${does}; bind ${name} to another key in [modal.${mode}] first`,
      });
    });
  }

  test("help, index and resize mode, whose way out has several keys, need all of them gone", () => {
    expect(refusal({ unbind: { help: ["<Esc>"] } })).toBeNull();
    expect(refusal({ unbind: { help: ["<Esc>", "q"] } })).toEqual({
      path: "unbind.help[1]",
      message:
        "q is the only key that leaves help mode; bind help_close to another key in [modal.help] first",
    });
    expect(refusal({ unbind: { index: ["<Esc>"] } })).toBeNull();
    expect(refusal({ unbind: { index: ["<Tab>", "<Esc>", "<C-[>", "q"] } })?.message).toMatch(
      /^q is the only key that leaves index mode; bind index_close/,
    );
    expect(refusal({ unbind: { resize: ["<Esc>", "<CR>", "q"] } })?.message).toMatch(
      /is the only key that leaves resize mode; bind resize_exit/,
    );
  });

  test("an override of the key in its mode is an error at that line", () => {
    expect(refusal({ modal: { insert: { "<Esc>": "scroll.down" } } })).toEqual({
      path: 'modal.insert."<Esc>"',
      message:
        "<Esc> is the only key that leaves insert mode; bind normal_mode to another key in [modal.insert] first",
    });
    expect(refusal({ modal: { pdf: { ":": "scroll.down" } } })).toEqual({
      path: 'modal.pdf.":"',
      message:
        ": is the only key that opens the command line in the PDF viewer; bind command_line to another key in [modal.pdf] first",
    });
  });

  test("an empty [keys] list for the key list is an error at that line", () => {
    expect(refusal({ keys: { show_keybinds: [] } })).toEqual({
      path: "keys.show_keybinds",
      message:
        "prefix+? is the only key that opens the key list in normal mode; bind show_keybinds to another key in [keys] first",
    });
  });

  test("a [keys] list that reaches only some modes is an error for the mode it leaves out", () => {
    // A plain key reaches normal mode and the PDF viewer only; help needs no key elsewhere.
    expect(refusal({ keys: { show_keybinds: ["Q"] } })).toBeNull();
    expect(refusal({ keys: { show_keybinds: ["Q"] }, unbind: { pdf: ["Q"] } })).toEqual({
      path: "unbind.pdf[0]",
      message:
        "Q is the only key that opens the key list in the PDF viewer; bind show_keybinds to another key in [keys] first",
    });
  });

  test("a [keys] key that a mode's own binding hides is an error at that key", () => {
    expect(refusal({ keys: { show_keybinds: ["?"] } })).toEqual({
      path: "keys.show_keybinds[0]",
      message:
        "? is find_backward in [modal.normal], so no key opens the key list in normal mode; bind show_keybinds to another key in [keys] first",
    });
  });

  test("normal mode's unbind takes the PDF viewer's way out too, and names normal mode", () => {
    expect(refusal({ unbind: { normal: [":"] } })?.path).toBe("unbind.normal[0]");
    expect(refusal({ unbind: { pdf: [":"] } })).toEqual({
      path: "unbind.pdf[0]",
      message:
        ": is the only key that opens the command line in the PDF viewer; bind command_line to another key in [modal.pdf] first",
    });
  });

  test("another [keys] binding that takes the key is an error at that binding", () => {
    expect(refusal({ keys: { new_tab: ["prefix+?"] } })).toEqual({
      path: "keys.new_tab[0]",
      message:
        "prefix+? is the only key that opens the key list in normal mode; bind show_keybinds to another key in [keys] first",
    });
  });

  test("giving the prefix's chord back to Firefox is an error at that entry", () => {
    expect(refusal({ firefox: { enable: ["ctrl+b"] } })).toEqual({
      path: "firefox.enable[0]",
      message:
        "prefix+? is the only key that opens the key list in normal mode; bind show_keybinds to another key in [keys] first",
    });
    expect(refusal({ firefox: { enable: ["esc"] } })).toBeNull();
  });

  test("with another key bound, the same lines load and the other key is the way out", () => {
    const ctrlC = { modal: { insert: { "<C-c>": "mode.normal" } } };
    expect(runs({ ...ctrlC, unbind: { insert: ["<Esc>"] } }, "insert", "ctrl+c")).toBe(
      "normal_mode",
    );
    expect(
      runs(
        { modal: { insert: { "<Esc>": "scroll.down", "<C-c>": "mode.normal" } } },
        "insert",
        "esc",
      ),
    ).toBe("scroll_down");
    expect(refusal({ keys: { show_keybinds: ["prefix+h"] } })).toBeNull();
    expect(refusal({ keys: { command_line: [";"] }, unbind: { normal: [":"] } })).toBeNull();
    expect(refusal({ keys: { new_tab: ["prefix+?"], show_keybinds: ["prefix+/"] } })).toBeNull();
  });

  test("a key the file takes from another way out's action is still a way out", () => {
    // ctrl+c bound to leave insert mode in [keys] reaches insert mode.
    expect(refusal({ keys: { normal_mode: ["ctrl+c"] }, unbind: { insert: ["<Esc>"] } })).toBe(
      null,
    );
  });

  test("normal mode's esc (stop_loading) is not a way out and unbinds as before", () => {
    expect(refusal({ unbind: { normal: ["<Esc>"] } })).toBeNull();
  });
});

describe("parseConfig: a way out removed", () => {
  test("is an error at the file's line, and no config is returned", () => {
    const r = parseConfig('[unbind]\ninsert = ["<Esc>"]\n');
    expect(r.config).toBeNull();
    expect(r.errors).toEqual([
      {
        line: 2,
        path: "unbind.insert[0]",
        message:
          "<Esc> is the only key that leaves insert mode; bind normal_mode to another key in [modal.insert] first",
      },
    ]);
  });

  test("an emptied [keys] list is an error at its line", () => {
    const r = parseConfig("[keys]\nshow_keybinds = []\n");
    expect(r.errors.map((e) => [e.line, e.path])).toEqual([[2, "keys.show_keybinds"]]);
  });

  test("loads with another key bound in the mode", () => {
    const r = parseConfig(
      '[unbind]\ninsert = ["<Esc>"]\n\n[modal.insert]\n"<C-c>" = "mode.normal"\n',
    );
    expect(r.errors).toEqual([]);
  });
});
