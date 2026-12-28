// `[unbind] all = true` and `[unbind] <mode> = "all"` (docs/specs/unbind-all.md behaviours 1 to 5,
// 8 and 12): every default binding goes, in every mode or in one, the file's own bindings stay,
// and each way out keeps its default key only while the file gives its action no other key.
import { describe, test, expect } from "vitest";
import { compileKeymap, KeymapError } from "../src/keys/keymap.ts";
import { MODES } from "../src/keys/modes.ts";
import { parseAgentKeys } from "../src/agent/agent-keys.ts";
import type { UserConfig } from "../src/config/defaults.ts";
import type { Mode } from "../src/keys/modes.ts";

/** Each mode's bindings, and the pdf context's, as `seq → action name`. */
function bound(user: UserConfig) {
  const km = compileKeymap(user);
  const out: Record<string, Record<string, string>> = {};
  for (const mode of MODES) {
    out[mode] = Object.fromEntries(km.sequences(mode).map((s) => [s.seq, s.name]));
  }
  out.pdf = Object.fromEntries(km.sequences("normal", "pdf").map((s) => [s.seq, s.name]));
  return out;
}

/** The ways out with their default keys (behaviour 4), as `bound` lists them. */
const WAYS_OUT_ONLY: Record<string, Record<string, string>> = {
  normal: { ":": "command_line", "ctrl+b ?": "show_keybinds" },
  pdf: { ":": "command_line", "ctrl+b ?": "show_keybinds" },
  insert: { esc: "normal_mode" },
  visual: { esc: "normal_mode" },
  element: { esc: "normal_mode" },
  command: { esc: "command_cancel" },
  hint: { esc: "hint_cancel" },
  help: { esc: "help_close", q: "help_close" },
  panel: { esc: "panel_close" },
  index: { tab: "index_close", esc: "index_close", "ctrl+[": "index_close", q: "index_close" },
  resize: { esc: "resize_exit", enter: "resize_exit", q: "resize_exit" },
};

describe("[unbind] all", () => {
  test("all = true leaves no default binding in any mode but the ways out", () => {
    const got = bound({ unbind: { all: true } });
    for (const [mode, want] of Object.entries(WAYS_OUT_ONLY)) {
      expect(got[mode], mode).toEqual(want);
    }
    expect(Object.keys(got).sort()).toEqual(Object.keys(WAYS_OUT_ONLY).sort());
  });

  test("all = false changes nothing", () => {
    expect(bound({ unbind: { all: false } })).toEqual(bound({}));
  });

  test('normal = "all" clears normal and its pdf context and leaves insert\'s defaults', () => {
    const got = bound({ unbind: { normal: "all" } });
    const before = bound({});
    expect(got.normal).toEqual(WAYS_OUT_ONLY.normal);
    expect(got.insert).toEqual(before.insert);
    expect(got.visual).toEqual(before.visual);
    // What [modal.pdf] adds stays; normal's share of the PDF viewer goes.
    expect(got.pdf?.["shift+j"]).toBe("pdf_next_page");
    expect(got.pdf?.j).toBeUndefined();
    expect(got.pdf?.[":"]).toBe("command_line");
  });

  test('pdf = "all" removes only what [modal.pdf] adds', () => {
    const got = bound({ unbind: { pdf: "all" } });
    const before = bound({});
    expect(got.pdf?.["shift+j"]).toBeUndefined();
    expect(got.pdf?.j).toBe(before.pdf?.j);
    expect(got.pdf?.[":"]).toBe("command_line");
    expect(got.normal).toEqual(before.normal);
  });

  test('all = true beside a mode list or a per-mode "all" compiles', () => {
    expect(() =>
      compileKeymap({ unbind: { all: true, normal: ["j"], visual: "all" } }),
    ).not.toThrow();
    expect(bound({ unbind: { all: true, normal: ["j"], visual: "all" } })).toEqual(
      bound({ unbind: { all: true } }),
    );
  });

  test("a binding the file writes stays under all, also one that repeats a default", () => {
    const got = bound({
      unbind: { all: true },
      keys: { new_tab: ["ctrl+t"] },
      modal: { normal: { j: "scroll.down", x: "tab.close" }, insert: { "<C-n>": "scroll.down" } },
    });
    expect(got.normal).toEqual({
      ...WAYS_OUT_ONLY.normal,
      "ctrl+t": "new_tab",
      j: "scroll_down",
      x: "close_tab",
    });
    expect(got.insert).toEqual({
      ...WAYS_OUT_ONLY.insert,
      "ctrl+t": "new_tab",
      "ctrl+n": "scroll_down",
    });
  });

  test("a way out the file binds elsewhere loses its default under all", () => {
    const got = bound({
      unbind: { all: true },
      keys: { show_keybinds: ["prefix+h"] },
      modal: { insert: { "<C-c>": "mode.normal" }, normal: { ";": "command.open" } },
    });
    expect(got.insert).toEqual({ "ctrl+c": "normal_mode", "ctrl+b h": "show_keybinds" });
    expect(got.normal).toEqual({ ";": "command_line", "ctrl+b h": "show_keybinds" });
    // [modal.normal] binds the pdf context too.
    expect(got.pdf).toEqual({ ";": "command_line", "ctrl+b h": "show_keybinds" });
    // Visual mode keeps its Esc: the file gave normal_mode no key there.
    expect(got.visual?.esc).toBe("normal_mode");
  });

  test("a file's binding that a removed default hid on the same key is bound again", () => {
    // [keys] bindings a default [modal.normal] key shadowed.
    expect(bound({ unbind: { all: true }, keys: { new_tab: ["j"] } }).normal?.j).toBe("new_tab");
    expect(
      bound({ unbind: { normal: "all" }, keys: { new_tab: ["ctrl+d"] } }).normal?.["ctrl+d"],
    ).toBe("new_tab");
    // A way out the file binds to a key a default held: no error, and the default goes.
    const help = bound({ unbind: { all: true }, keys: { show_keybinds: ["?"] } });
    expect(help.normal).toEqual({ ":": "command_line", "?": "show_keybinds" });
    // A [modal.normal] key that a removed [modal.pdf] default hid in the PDF viewer.
    const pdf = bound({ unbind: { all: true }, modal: { normal: { J: "tab.next" } } });
    expect(pdf.normal?.["shift+j"]).toBe("next_tab");
    expect(pdf.pdf?.["shift+j"]).toBe("next_tab");
    // pdf = "all" alone: normal mode's own key shows through where [modal.pdf]'s went.
    expect(bound({ unbind: { pdf: "all" } }).pdf?.["shift+j"]).toBe(bound({}).normal?.["shift+j"]);
  });

  test("a per-mode switch keeps the star on every change the file made", () => {
    const km = compileKeymap({ unbind: { normal: "all", visual: ["y"] } });
    expect(km.isOverridden("yank_selection")).toBe(true);
    expect(km.isOverridden("scroll_down")).toBe(false);
  });

  test("keptKeys names the defaults a way out kept, and nothing without the switch", () => {
    const km = compileKeymap({
      unbind: { all: true },
      modal: { insert: { "<C-c>": "mode.normal" } },
    });
    expect(km.keptKeys("normal_mode")).toEqual(["esc [visual]", "esc [element]"]);
    expect(km.keptKeys("command_line")).toEqual([":"]);
    expect(km.keptKeys("show_keybinds")).toEqual(["ctrl+b ?"]);
    expect(km.keptKeys("scroll_down")).toEqual([]);
    expect(compileKeymap({}).keptKeys("normal_mode")).toEqual([]);
  });

  test("defaultsOff says which modes the switch cleared", () => {
    expect(compileKeymap({}).defaultsOff()).toBeNull();
    expect(compileKeymap({ unbind: { all: false, normal: ["j"] } }).defaultsOff()).toBeNull();
    expect(compileKeymap({ unbind: { all: true } }).defaultsOff()).toBe("all");
    expect(compileKeymap({ unbind: { visual: "all", normal: "all" } }).defaultsOff()).toEqual([
      "normal",
      "visual",
    ]);
  });

  test("with the switch on, only the actions whose keys the file wrote are overridden", () => {
    const km = compileKeymap({
      unbind: { all: true },
      keys: { new_tab: ["ctrl+t"], mute_tab: [] },
      modal: { normal: { x: "tab.close" } },
    });
    expect(km.isOverridden("new_tab")).toBe(true);
    expect(km.isOverridden("mute_tab")).toBe(true);
    expect(km.isOverridden("close_tab")).toBe(true);
    expect(km.isOverridden("scroll_down")).toBe(false);
    expect(km.isOverridden("normal_mode")).toBe(false);
  });

  test("the prefix stays under all, at the default and at the user's chord", () => {
    expect(compileKeymap({ unbind: { all: true } }).prefix).toEqual(compileKeymap({}).prefix);
    const km = compileKeymap({ unbind: { all: true }, keys: { prefix: "ctrl+a" } });
    expect(km.sequences("normal").find((s) => s.name === "show_keybinds")?.seq).toBe("ctrl+a ?");
  });

  test("unbinding a kept way out one at a time under all is still an error", () => {
    let err: unknown;
    try {
      compileKeymap({ unbind: { all: true, insert: ["<Esc>"] } });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(KeymapError);
    expect((err as KeymapError).path).toBe("unbind.insert[0]");
  });

  test("[firefox] enable and [sites] unbind behave the same with the switch on", () => {
    // ctrl+t loses its binding under all and is Firefox's again once enabled.
    const km = compileKeymap({ unbind: { all: true }, firefox: { enable: ["ctrl+t"] } });
    expect(km.sequences("normal").some((s) => s.seq === "ctrl+t")).toBe(false);
    const site = compileKeymap({
      unbind: { all: true },
      modal: { normal: { t: "tab.new" } },
      sites: { "example.com": { unbind: ["t"] } },
    });
    const rule = site.site("example.com");
    expect(rule).not.toBeNull();
    expect(site.trie("normal" as Mode, "page", rule).children.has("t")).toBe(false);
    expect(site.trie("normal" as Mode).children.has("t")).toBe(true);
  });

  test("the agent's keys parse the same with the switch on", () => {
    // parseAgentKeys reads the default keymap, never the user's (behaviour 12).
    const before = parseAgentKeys("j gg");
    compileKeymap({ unbind: { all: true } });
    expect(before.ok).toBe(true);
    expect(parseAgentKeys("j gg")).toEqual(before);
  });
});
