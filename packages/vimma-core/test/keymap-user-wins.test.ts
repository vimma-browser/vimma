// A [keys] binding the user wrote on a default action's key (#1633): the user's binding wins, the
// default action loses only that key, and a warning names the clash instead of the whole file
// being refused. Two of the user's own bindings on one key stay an error.
import { describe, test, expect } from "vitest";
import { compileKeymap, KeymapError } from "../src/keys/keymap.ts";
import { parseConfig } from "../src/config/config.ts";

const ctrlPagedown = (keymap: ReturnType<typeof compileKeymap>) =>
  keymap.trie("normal").children.get("ctrl+pagedown")?.action?.name;

describe("compileKeymap: a user binding on a default's key", () => {
  test("wins, and the default keeps its other keys", () => {
    const keymap = compileKeymap({ keys: { new_tab: ["ctrl+pagedown"] } });
    expect(ctrlPagedown(keymap)).toBe("new_tab");
    expect(keymap.bindingsFor("next_tab")).toEqual(["ctrl+tab", "gt"]);
    expect(keymap.trie("insert").children.get("ctrl+tab")?.action?.name).toBe("next_tab");
    expect(keymap.isOverridden("next_tab")).toBe(true);
    expect(keymap.warnings).toEqual([
      {
        path: "keys.new_tab[0]",
        message: '"ctrl+pagedown" takes next_tab\'s default key; next_tab keeps ctrl+tab and gt',
      },
    ]);
  });

  test("a default left with no key says how to give it one", () => {
    const keymap = compileKeymap({ keys: { new_tab: ["prefix+c", "prefix+shift+t"] } });
    expect(keymap.bindingsFor("rename_tab")).toEqual([]);
    expect(keymap.warnings).toEqual([
      {
        path: "keys.new_tab[1]",
        message:
          '"prefix+shift+t" takes rename_tab\'s default key, so rename_tab has no key:' +
          " bind it under [keys] to get it back",
      },
    ]);
  });

  // docs/guide.md, "Temporary containers": the tab back on ctrl+b t, with the pane freed.
  test("temporary_tab on prefix+t with temporary_pane freed warns about nothing", () => {
    const keymap = compileKeymap({ keys: { temporary_tab: ["prefix+t"], temporary_pane: [] } });
    const node = keymap.trie("normal").children.get("ctrl+b")?.children.get("t");
    expect(node?.action?.name).toBe("temporary_tab");
    expect(keymap.bindingsFor("temporary_pane")).toEqual([]);
    expect(keymap.warnings).toEqual([]);
  });

  test("a key the defaults leave free warns about nothing", () => {
    expect(compileKeymap({ keys: { new_tab: ["prefix+c", "ctrl+alt+c"] } }).warnings).toEqual([]);
    expect(compileKeymap().warnings).toEqual([]);
  });

  test("a taken key shadowed by a modal binding falls back to the user's action", () => {
    // In insert mode a suggestion list's ctrl+p hides [keys]' ctrl+p, which runs outside a list.
    const keymap = compileKeymap({ keys: { reload: ["ctrl+p"] } });
    expect(keymap.fallback("insert", "ctrl+p")?.name).toBe("reload");
    expect(keymap.warnings).toMatchObject([{ message: expect.stringMatching(/print_page/) }]);
  });

  test("the kept keys are named alone, as a pair, or as a list", () => {
    expect(compileKeymap({ keys: { reload: ["prefix+x"] } }).warnings).toEqual([
      {
        path: "keys.reload[0]",
        message: '"prefix+x" takes break_pane\'s default key; break_pane keeps prefix+!',
      },
    ]);
    expect(compileKeymap({ keys: { reload: ["ctrl+t"] } }).warnings).toEqual([
      {
        path: "keys.reload[0]",
        message: '"ctrl+t" takes new_tab\'s default key; new_tab keeps prefix+c and t',
      },
    ]);
    expect(compileKeymap({ keys: { reload: ["alt+left"] } }).warnings).toEqual([
      {
        path: "keys.reload[0]",
        message:
          '"alt+left" takes history_back\'s default key; history_back keeps H, <C-o> and <C-[>',
      },
    ]);
  });

  test("a modal binding of the user's on a default [keys] key hides it there, taking nothing", () => {
    // In its own mode the modal binding runs, and the [keys] one is still what a fallback runs.
    const keymap = compileKeymap({ modal: { insert: { "ctrl+t": "reload" } } });
    expect(keymap.warnings).toEqual([]);
    expect(keymap.trie("insert").children.get("ctrl+t")?.action?.name).toBe("reload");
    expect(keymap.fallback("insert", "ctrl+t")?.name).toBe("new_tab");
    expect(keymap.trie("normal").children.get("ctrl+t")?.action?.name).toBe("new_tab");
    expect(keymap.isOverridden("new_tab")).toBe(false);
  });

  test("a key left only in modes the default is not bound in takes nothing from it", () => {
    // ctrl+j is web_search's outside text fields and the field's Enter in them; [unbind] takes it
    // from both bindings everywhere else, so the user's ctrl+j shares no mode with web_search's.
    const elsewhere = ["normal", "visual", "hint", "element", "panel", "resize", "index", "pdf"];
    const keymap = compileKeymap({
      keys: { reload: ["ctrl+j"] },
      unbind: Object.fromEntries(elsewhere.map((mode) => [mode, ["ctrl+j"]])),
    });
    expect(keymap.warnings).toEqual([]);
  });

  test("listing the default action's own keys takes the key without a warning", () => {
    const keymap = compileKeymap({
      keys: { new_tab: ["ctrl+pagedown"], next_tab: ["ctrl+tab"] },
    });
    expect(ctrlPagedown(keymap)).toBe("new_tab");
    expect(keymap.warnings).toEqual([]);
  });

  test("two of the user's own bindings on one key stay an error", () => {
    expect(() =>
      compileKeymap({ keys: { new_tab: ["ctrl+alt+c"], quit: ["ctrl+alt+c"] } }),
    ).toThrow(KeymapError);
  });
});

describe("parseConfig: a user binding on a default's key", () => {
  test("applies the file, with the warning at the user's line", () => {
    const r = parseConfig('[keys]\nnew_tab = "ctrl+pagedown"\n');
    expect(r.errors).toEqual([]);
    expect(r.config).not.toBeNull();
    expect(r.keymap && ctrlPagedown(r.keymap)).toBe("new_tab");
    expect(r.warnings).toEqual([
      {
        line: 2,
        path: "keys.new_tab",
        message: '"ctrl+pagedown" takes next_tab\'s default key; next_tab keeps ctrl+tab and gt',
      },
    ]);
  });

  test("an alias is named as the user wrote it", () => {
    const r = parseConfig('[keys]\nprev_workspace = ["prefix+n"]\n');
    expect(r.warnings).toMatchObject([{ line: 2, path: "keys.prev_workspace[0]" }]);
  });

  test("macOS's default keys decide the clash", () => {
    // meta+9 is select_last_tab on macOS only.
    const text = '[keys]\nnew_tab = "meta+9"\n';
    expect(parseConfig(text).warnings).toEqual([]);
    expect(parseConfig(text, { mac: true }).warnings).toMatchObject([
      { line: 2, path: "keys.new_tab", message: expect.stringMatching(/select_last_tab/) },
    ]);
  });
});
