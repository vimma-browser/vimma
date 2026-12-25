import { describe, test, expect } from "vitest";
import {
  parseKey,
  parseBinding,
  displayKey,
  displayBinding,
  displayChordText,
} from "../src/keys/keys.ts";
import { compileKeymap } from "../src/keys/keymap.ts";
import { createDispatcher } from "../src/keys/dispatcher.ts";
import { parseConfig } from "../src/config/config.ts";
import { taughtKeys, LESSONS } from "../src/system/tutor.ts";
import { bindingTable } from "../src/ui/help.ts";
import {
  prefixRules,
  prefixRefusal,
  prefixNote,
  prefixListKeys,
  composedRefusal,
} from "../src/system/setup-steps.ts";

// #2565: macOS names the Command and Option keys cmd and opt, so every key Vimma shows there
// does too; config.toml keeps reading meta+ and alt+, and reads cmd+ and opt+ on every platform.

const keys = { prefix: parseKey("ctrl+b"), leader: parseKey("space") };

describe("displayKey and displayBinding on macOS", () => {
  test.each([
    ["meta+l", "cmd+l"],
    ["alt+w", "opt+w"],
    ["ctrl+alt+shift+meta+x", "ctrl+opt+shift+cmd+x"],
    ["meta+minus", "cmd+minus"],
    ["shift+meta+left", "shift+cmd+left"],
    ["ctrl+l", "ctrl+l"],
    ["-", "-"],
  ])("%s shows as %s on macOS", (text, mac) => {
    expect(displayKey(parseKey(text), { mac: true })).toBe(mac);
  });

  test("Linux shows meta and alt, as before", () => {
    expect(displayKey(parseKey("meta+l"))).toBe("meta+l");
    expect(displayKey(parseKey("alt+w"), { mac: false })).toBe("alt+w");
    expect(displayBinding("prefix+x", { ...keys, prefix: parseKey("alt+b") })).toBe("alt+b x");
  });

  test("a binding shows its prefix, leader and chords with the Mac names", () => {
    const mac = { prefix: parseKey("meta+b"), leader: parseKey("alt+space"), mac: true };
    expect(displayBinding("prefix+x", mac)).toBe("cmd+b x");
    expect(displayBinding("<leader>ff", mac)).toBe("opt+space ff");
    expect(displayBinding("g<D-w>", mac)).toBe("g cmd+w");
    expect(displayBinding("meta+k alt+j", mac)).toBe("cmd+k opt+j");
  });

  test("what macOS shows reads back as the same keys", () => {
    const mac = { prefix: parseKey("meta+b"), leader: parseKey("alt+space"), mac: true };
    for (const text of ["prefix+x", "meta+k alt+j", "ctrl+alt+shift+meta+x"]) {
      const shown = displayBinding(text, mac);
      const linux = displayBinding(text, { ...mac, mac: false });
      expect(parseBinding(shown)).toEqual(parseBinding(linux));
    }
  });

  test("a canonical chord's text shows with the Mac names, and stays as it is elsewhere", () => {
    expect(displayChordText("shift+meta+q", { mac: true })).toBe("shift+cmd+q");
    expect(displayChordText("alt+minus", { mac: true })).toBe("opt+minus");
    expect(displayChordText("meta+q")).toBe("meta+q");
    // A pending special or a count is no chord: it stays as it is.
    expect(displayChordText("prefix", { mac: true })).toBe("prefix");
    expect(displayChordText("2", { mac: true })).toBe("2");
  });
});

describe("config.toml reads cmd+ and opt+ on every platform", () => {
  test("cmd+ and opt+ are meta+ and alt+", () => {
    expect(parseKey("cmd+l")).toEqual(parseKey("meta+l"));
    expect(parseKey("opt+w")).toEqual(parseKey("alt+w"));
    expect(parseKey("ctrl+opt+shift+cmd+x")).toEqual(parseKey("ctrl+alt+shift+meta+x"));
  });

  test("a config written on a Mac loads on Linux and binds the same chords", () => {
    const text = '[keys]\nprefix = "opt+b"\nfocus_urlbar = ["cmd+l", "opt+d"]\n';
    const linux = parseConfig(text, { mac: false });
    expect(linux.errors).toEqual([]);
    expect(linux.keymap!.keysFor("focus_urlbar").slice(0, 2)).toEqual(["meta+l", "alt+d"]);
    expect(linux.keymap!.legend()).toBe("prefix = alt+b");
    const mac = parseConfig(text, { mac: true }).keymap!;
    expect(mac.keysFor("focus_urlbar").slice(0, 2)).toEqual(["cmd+l", "opt+d"]);
    expect(mac.legend()).toBe("prefix = opt+b");
  });
});

describe("the keymap shows macOS's keys with the Mac names", () => {
  test("keysFor, legend, commands and addonKeys", () => {
    const mac = compileKeymap({}, { mac: true });
    expect(mac.mac).toBe(true);
    expect(mac.keysFor("focus_urlbar")).toContain("cmd+l");
    expect(mac.keysFor("select_tab_1")).toContain("cmd+1");
    expect(mac.keysFor("focus_urlbar").join(" ")).not.toMatch(/meta/);
    // Config notation stays as written.
    expect(mac.bindingsFor("focus_urlbar")).toContain("meta+l");
    const linux = compileKeymap({}, { mac: false });
    expect(linux.mac).toBe(false);
    expect(linux.keysFor("select_tab_1")).toContain("alt+1");
  });

  test("the status bar's pending keys", () => {
    const user = { keys: { reload: ["meta+k r"], next_tab: ["alt+k s"] } };
    const mac = createDispatcher(compileKeymap(user, { mac: true }));
    mac.dispatch("normal", parseKey("meta+k"));
    expect(mac.pending()).toEqual(["cmd+k"]);
    mac.reset();
    mac.dispatch("normal", parseKey("alt+k"));
    expect(mac.pending()).toEqual(["opt+k"]);
    const linux = createDispatcher(compileKeymap(user, { mac: false }));
    linux.dispatch("normal", parseKey("meta+k"));
    expect(linux.pending()).toEqual(["meta+k"]);
  });
});

describe("the key list's Firefox keys on macOS", () => {
  test("a Firefox key [firefox] enable keeps on shows with the Mac names", () => {
    const firefox = [{ chord: "alt+meta+f", id: "key_search2", label: "Search" }];
    const row = (mac: boolean) =>
      bindingTable(compileKeymap({}, { mac }), { firefox }).find((r) => r.id === "key_search2");
    expect(row(true)?.bindings).toEqual(["opt+cmd+f"]);
    expect(row(false)?.bindings).toEqual(["alt+meta+f"]);
  });
});

describe("the tutor on macOS", () => {
  test("lesson 4 teaches cmd+l for the address bar (#2561)", () => {
    const key = LESSONS.flatMap((l) => l.keys).find((k) => k.action === "focus_urlbar")!;
    expect(taughtKeys(compileKeymap({}, { mac: true }), key)).toEqual(["I", "cmd+l"]);
    expect(taughtKeys(compileKeymap({}, { mac: false }), key)).toEqual(["I", "ctrl+l"]);
  });
});

describe("the setup's prefix step on macOS", () => {
  const mac = prefixRules(compileKeymap({}, { mac: true }));
  const linux = prefixRules(compileKeymap({}, { mac: false }));

  test("refusals and notes name cmd and opt", () => {
    expect(prefixRefusal("meta+q", mac)).toBe(
      "cmd+q is quit (macOS's own key), which Vimma leaves to Firefox and the system.",
    );
    expect(prefixNote("meta+a", mac)).toBe(
      "cmd+a is also Firefox's select all; as the prefix, it no longer does that.",
    );
    expect(prefixRefusal("w", mac)).toBe(
      "w alone is a key you type: the prefix needs ctrl, opt or cmd with it, such as ctrl+a.",
    );
    expect(prefixRefusal("w", linux)).toBe(
      "w alone is a key you type: the prefix needs ctrl, alt or meta with it, such as ctrl+a.",
    );
  });

  test("the keys that would list every key show the recorded prefix with the Mac names", () => {
    expect(prefixListKeys("meta+a", mac)).toEqual(
      prefixListKeys("ctrl+a", mac).map((k) => k.replace("ctrl+a", "cmd+a")),
    );
    expect(prefixListKeys("meta+a", mac).join(" ")).toMatch(/cmd\+a/);
    expect(prefixListKeys("meta+a", linux).join(" ")).toMatch(/meta\+a/);
  });

  test("a character Option composes is explained with opt and cmd", () => {
    const e = { key: "∑", code: "KeyW", altKey: true };
    expect(composedRefusal(e, "∑", { mac: true })).toBe(
      "opt+w types ∑ on this keyboard, so Vimma sees ∑, not opt+w. Choose a key with ctrl or cmd.",
    );
  });
});
