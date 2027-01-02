import { describe, test, expect } from "vitest";
import { createDispatcher } from "../src/keys/dispatcher.ts";
import { compileKeymap } from "../src/keys/keymap.ts";
import { chordFromEvent, formatKey, parseKey } from "../src/keys/keys.ts";

import type { Mode } from "../src/keys/modes.ts";
import type { Chord } from "../src/keys/keys.ts";
import type { DispatchResult } from "../src/keys/dispatcher.ts";
import type { ActionDef } from "../src/keys/actions.ts";
import type { Keymap, TrieNode } from "../src/keys/keymap.ts";

/** Feed space-separated chords; return all results. */
function feed(d: ReturnType<typeof createDispatcher>, mode: Mode, keys: string) {
  return keys.split(" ").map((k) => d.dispatch(mode, parseKey(k)));
}
const last = <T>(arr: T[]) => arr[arr.length - 1];
const make = (cfg?: Parameters<typeof compileKeymap>[0]) => createDispatcher(compileKeymap(cfg));
/** The id of the action a result runs, if it runs one. */
const actionId = (r: DispatchResult | undefined) =>
  r?.kind === "action" ? r.action.id : undefined;
/** The chord a keydown makes, failing the test where it makes none. */
const made = (chord: Chord | null): Chord => {
  if (chord === null) throw new Error("the keydown made no chord");
  return chord;
};

describe("dispatcher (spec acceptance criteria)", () => {
  test("ctrl+b then ? in normal mode shows help after pending", () => {
    const r = feed(make(), "normal", "ctrl+b ?");
    expect(r[0]).toEqual({ kind: "pending" });
    expect(r[1]).toEqual({ kind: "action", action: { id: "help.show" } });
  });

  test("ctrl+b then ? in insert mode shows help (prefix layer is global)", () => {
    expect(last(feed(make(), "insert", "ctrl+b ?"))).toEqual({
      kind: "action",
      action: { id: "help.show" },
    });
  });

  test("ctrl+b f g opens live grep; ctrl+b f then an unbound key cancels (live-grep)", () => {
    const r = feed(make(), "normal", "ctrl+b f g");
    expect(r[0]).toEqual({ kind: "pending" });
    expect(r[1]).toEqual({ kind: "pending" });
    expect(r[2]).toEqual({ kind: "action", action: { id: "grep.open" } });
    const d = make();
    feed(d, "normal", "ctrl+b f");
    expect(d.dispatch("normal", parseKey("x")).kind).not.toBe("action");
    expect(d.pending()).toEqual([]);
  });

  test("j in insert mode passes through", () => {
    expect(feed(make(), "insert", "j")[0]).toEqual({ kind: "pass" });
  });

  test("esc in insert mode returns to normal", () => {
    expect(feed(make(), "insert", "esc")[0]).toEqual({
      kind: "action",
      action: { id: "mode.normal" },
    });
  });

  test("ctrl+b then 3 jumps to view 3", () => {
    expect(last(feed(make(), "normal", "ctrl+b 3"))).toEqual({
      kind: "action",
      action: { id: "tab.goto_view", arg: 3 },
    });
  });

  test("3 g t carries a count; g t alone does not", () => {
    const d = make();
    expect(last(feed(d, "normal", "3 g t"))).toEqual({
      kind: "action",
      action: { id: "tab.next", count: 3 },
    });
    expect(last(feed(d, "normal", "g t"))).toEqual({
      kind: "action",
      action: { id: "tab.next" },
    });
  });

  test("multi-digit counts accumulate including zero", () => {
    expect(last(feed(make(), "normal", "1 0 j"))).toEqual({
      kind: "action",
      action: { id: "scroll.down", count: 10 },
    });
  });

  test("0 without a count is not a count", () => {
    expect(feed(make(), "normal", "0")[0]).toEqual({ kind: "pass" });
  });

  test("a count followed by an unbound key cancels", () => {
    expect(last(feed(make(), "normal", "3 z"))).toEqual({ kind: "cancel" });
  });

  test("ctrl+b then an unbound key cancels", () => {
    expect(last(feed(make(), "normal", "ctrl+b y"))).toEqual({ kind: "cancel" });
  });

  test("ctrl+b then esc cancels", () => {
    expect(last(feed(make(), "normal", "ctrl+b esc"))).toEqual({ kind: "cancel" });
  });

  test("with prefix ctrl+a, ctrl+b passes and ctrl+a c opens a tab", () => {
    const d = make({ keys: { prefix: "ctrl+a" } });
    expect(feed(d, "normal", "ctrl+b")[0]).toEqual({ kind: "pass" });
    expect(last(feed(d, "normal", "ctrl+a c"))).toEqual({
      kind: "action",
      action: { id: "tab.new" },
    });
  });

  test("an ambiguous sequence resolves to the shorter binding on flush", () => {
    const d = make({ modal: { normal: { g: "tab.new", gg: "scroll.top" } } });
    expect(feed(d, "normal", "g")[0]).toEqual({ kind: "pending" });
    expect(d.flush()).toEqual({ kind: "action", action: { id: "tab.new" } });
    expect(d.pending()).toEqual([]);
  });

  test("an ambiguous sequence resolves to the longer binding when the next key completes it", () => {
    const d = make({ modal: { normal: { g: "tab.new", gg: "scroll.top" } } });
    expect(last(feed(d, "normal", "g g"))).toEqual({
      kind: "action",
      action: { id: "scroll.top" },
    });
  });

  test("an ambiguous sequence followed by a non-continuing key runs the shorter and asks for replay", () => {
    const d = make({ modal: { normal: { g: "tab.new", gg: "scroll.top" } } });
    feed(d, "normal", "g");
    // j does not continue "g": the pending "g" resolves and the host must replay j
    const r = d.dispatch("normal", parseKey("j"));
    expect(r).toEqual({ kind: "action", action: { id: "tab.new" }, replay: true });
    expect(d.pending()).toEqual([]);
    expect(d.dispatch("normal", parseKey("j"))).toEqual({
      kind: "action",
      action: { id: "scroll.down" },
    });
  });

  test("ambiguous() is true only while flush() would resolve to an action", () => {
    const d = make({ modal: { normal: { g: "tab.new", gg: "scroll.top" } } });
    expect(d.ambiguous()).toBe(false);
    feed(d, "normal", "g");
    expect(d.ambiguous()).toBe(true);
    d.dispatch("normal", parseKey("g"));
    expect(d.ambiguous()).toBe(false);
  });

  test("a bare prefix, a dead modal prefix and a count are pending but not ambiguous", () => {
    const d = make();
    feed(d, "insert", "ctrl+b");
    expect(d.pending()).toEqual(["prefix"]);
    expect(d.ambiguous()).toBe(false);
    d.reset();
    feed(d, "normal", "g");
    expect(d.ambiguous()).toBe(false);
    d.reset();
    feed(d, "normal", "3");
    expect(d.ambiguous()).toBe(false);
  });

  test("flush with nothing pending returns null; flush on a dead prefix cancels", () => {
    const d = make();
    expect(d.flush()).toBeNull();
    feed(d, "normal", "g");
    expect(d.flush()).toEqual({ kind: "cancel" });
  });

  test("space n toggles the side panel in normal mode", () => {
    const d = make({ keys: { toggle_sidebar: ["prefix+b", "<leader>n"] } });
    expect(last(feed(d, "normal", "space n"))).toEqual({
      kind: "action",
      action: { id: "sidebar.toggle" },
    });
  });

  test("by default no leader binding exists: space n does not open the side panel", () => {
    const results = feed(make(), "normal", "space n");
    expect(results[0]).toEqual({ kind: "pass" });
    expect(results.some((r) => actionId(r) === "sidebar.toggle")).toBe(false);
    expect(last(feed(make(), "normal", "space b"))).not.toMatchObject({
      action: { id: "bookmarks.toggle" },
    });
  });

  test("leader bindings from [keys] do not fire in insert mode", () => {
    expect(feed(make(), "insert", "space")[0]).toEqual({ kind: "pass" });
  });

  test("replacing new_tab's chords removes prefix+c", () => {
    const d = make({ keys: { new_tab: ["ctrl+alt+c"] } });
    expect(last(feed(d, "normal", "ctrl+b c"))).toEqual({ kind: "cancel" });
    expect(last(feed(d, "normal", "ctrl+alt+c"))).toEqual({
      kind: "action",
      action: { id: "tab.new" },
    });
  });

  test("a dead modal sequence cancels", () => {
    expect(last(feed(make(), "normal", "g z"))).toEqual({ kind: "cancel" });
  });

  test("esc during a pending sequence cancels", () => {
    expect(last(feed(make(), "normal", "g esc"))).toEqual({ kind: "cancel" });
  });

  test("modal bindings override globals in their mode", () => {
    const d = make({
      keys: { next_workspace: ["ctrl+i"] },
      modal: { normal: { "<C-i>": "scroll.down" } },
    });
    expect(feed(d, "normal", "ctrl+i")[0]).toEqual({
      kind: "action",
      action: { id: "scroll.down" },
    });
    expect(feed(d, "insert", "ctrl+i")[0]).toEqual({
      kind: "action",
      action: { id: "workspace.next" },
    });
  });

  test("ctrl+b ) switches workspace in every mode", () => {
    for (const mode of ["normal", "insert", "visual", "panel"] as const) {
      expect(actionId(last(feed(make(), mode, "ctrl+b )")))).toBe("workspace.next");
    }
  });

  test("ctrl+b ( and ctrl+b ) go to the previous and next workspace in every mode", () => {
    for (const mode of ["normal", "insert", "visual", "panel"] as const) {
      expect(last(feed(make(), mode, "ctrl+b ("))).toEqual({
        kind: "action",
        action: { id: "workspace.previous" },
      });
      expect(last(feed(make(), mode, "ctrl+b )"))).toEqual({
        kind: "action",
        action: { id: "workspace.next" },
      });
    }
  });

  test("ctrl+b ( matches the character, so shift+8 on a Finnish layout works too", () => {
    const d = make();
    const ev = { ctrlKey: false, altKey: false, shiftKey: true, metaKey: false };
    d.dispatch("normal", parseKey("ctrl+b"));
    // event.key is "(" whichever key made it: shift+9 (US) or shift+8 (Finnish).
    expect(d.dispatch("normal", made(chordFromEvent({ ...ev, key: "(" })))).toEqual({
      kind: "action",
      action: { id: "workspace.previous" },
    });
  });

  test("ctrl+b 0 is still not bound", () => {
    expect(last(feed(make(), "normal", "ctrl+b 0"))).toEqual({ kind: "cancel" });
  });

  test("ctrl+i and ctrl+u no longer switch workspace in any mode", () => {
    for (const mode of ["normal", "insert", "visual", "panel"] as const) {
      for (const key of ["ctrl+i", "ctrl+u"]) {
        const id = actionId(feed(make(), mode, key)[0]);
        expect(id === "workspace.next" || id === "workspace.previous", `${mode} ${key}`).toBe(
          false,
        );
      }
    }
  });

  test.each([
    ["ctrl+d", "scroll.half_down"],
    ["ctrl+u", "scroll.half_up"],
    ["ctrl+e", "scroll.down"],
    ["ctrl+y", "scroll.up"],
    ["ctrl+o", "history.back"],
    ["ctrl+i", "history.forward"],
    ["d", "scroll.half_down"],
    ["u", "scroll.half_up"],
  ])("%s in normal mode runs %s, as in vim", (key, id) => {
    expect(feed(make(), "normal", key)[0]).toEqual({ kind: "action", action: { id } });
  });

  test.each(["ctrl+d", "ctrl+u", "ctrl+e", "ctrl+y", "ctrl+o", "ctrl+i"])(
    "%s in insert mode passes to the page",
    (key) => {
      expect(feed(make(), "insert", key)[0]).toEqual({ kind: "pass" });
    },
  );

  test("a count carries to ctrl+d", () => {
    expect(last(feed(make(), "normal", "3 ctrl+d"))).toEqual({
      kind: "action",
      action: { id: "scroll.half_down", count: 3 },
    });
  });

  test("help mode: esc closes, / filters", () => {
    const d = make();
    expect(feed(d, "help", "esc")[0]).toEqual({ kind: "action", action: { id: "help.close" } });
    expect(feed(d, "help", "/")[0]).toEqual({ kind: "action", action: { id: "help.filter" } });
  });

  test("reset clears pending state", () => {
    const d = make();
    feed(d, "normal", "ctrl+b");
    expect(d.pending().length).toBe(1);
    d.reset();
    expect(d.pending()).toEqual([]);
    expect(feed(d, "normal", "c")[0]).toEqual({ kind: "pass" });
  });

  test("pending() reports the buffered chords for the status bar", () => {
    const d = make();
    feed(d, "normal", "ctrl+b");
    expect(d.pending()).toEqual(["prefix"]);
    d.reset();
    feed(d, "normal", "2 g");
    expect(d.pending()).toEqual(["2", "g"]);
  });

  test("a mode switch mid-sequence starts fresh", () => {
    const d = make();
    feed(d, "normal", "g");
    expect(feed(d, "insert", "t")[0]).toEqual({ kind: "pass" });
  });

  test("an unknown mode is rejected", () => {
    expect(() => make().dispatch("bogus" as any, parseKey("j"))).toThrow(/mode/);
  });
});

describe("copy mode keys (spec m1-copy-mode)", () => {
  test.each([
    ["v", "selection.toggle"],
    ["0", "caret.line_start"],
    ["$", "caret.line_end"],
    ["g g", "caret.top"],
    ["G", "caret.bottom"],
    ["y", "selection.yank"],
  ])("%s in visual mode runs %s", (keys, id) => {
    expect(last(feed(make(), "visual", keys))).toEqual({ kind: "action", action: { id } });
  });

  test("a count repeats a caret motion", () => {
    expect(last(feed(make(), "visual", "3 w"))).toEqual({
      kind: "action",
      action: { id: "caret.word_forward", count: 3 },
    });
  });
});

describe("copy mode entry keys (issue #2748)", () => {
  // Vim's v and V start a selection; tmux's ctrl+b [ enters with only a caret.
  test.each([
    ["v", "mode.visual_select"],
    ["V", "mode.visual_line"],
    ["ctrl+b [", "mode.visual"],
  ])("%s in normal mode runs %s", (keys, id) => {
    expect(last(feed(make(), "normal", keys))).toEqual({ kind: "action", action: { id } });
  });

  test.each([
    ["v", "selection.toggle"],
    ["V", "selection.line"],
  ])("%s in copy mode still runs %s", (keys, id) => {
    expect(last(feed(make(), "visual", keys))).toEqual({ kind: "action", action: { id } });
  });
});

describe("copy mode: Vim motions, selection and yank keys", () => {
  test.each([
    ["e", "caret.word_end"],
    ["g e", "caret.word_end_backward"],
    ["W", "caret.bigword_forward"],
    ["B", "caret.bigword_backward"],
    ["E", "caret.bigword_end"],
    ["^", "caret.first_nonblank"],
    ["{", "caret.paragraph_backward"],
    ["}", "caret.paragraph_forward"],
    [";", "caret.find_repeat"],
    [",", "caret.find_repeat_reverse"],
    ["V", "selection.line"],
    ["o", "selection.swap"],
    ["i w", "selection.inner_word"],
    ["a w", "selection.a_word"],
    ["i p", "selection.inner_block"],
    ["a p", "selection.a_block"],
    ["Y", "selection.yank_lines"],
  ])("%s in visual mode runs %s", (keys, id) => {
    expect(last(feed(make(), "visual", keys))).toEqual({ kind: "action", action: { id } });
  });

  test.each([
    ["f", "caret.find_forward"],
    ["F", "caret.find_backward"],
    ["t", "caret.till_forward"],
    ["T", "caret.till_backward"],
  ])("%s waits for a character, then runs %s with it", (key, id) => {
    const d = make();
    expect(d.dispatch("visual", parseKey(key))).toEqual({ kind: "pending" });
    expect(d.ambiguous()).toBe(false);
    expect(d.pending()).toEqual([formatKey(parseKey(key))]);
    expect(d.dispatch("visual", parseKey("x"))).toEqual({
      kind: "action",
      action: { id, char: "x" },
    });
    expect(d.pending()).toEqual([]);
  });

  test("the character keeps its case, and shifted characters are themselves", () => {
    expect(last(feed(make(), "visual", "f X"))).toEqual({
      kind: "action",
      action: { id: "caret.find_forward", char: "X" },
    });
    expect(last(feed(make(), "visual", "t {"))).toEqual({
      kind: "action",
      action: { id: "caret.till_forward", char: "{" },
    });
    expect(last(feed(make(), "visual", "f space"))).toEqual({
      kind: "action",
      action: { id: "caret.find_forward", char: " " },
    });
  });

  test("a bound key is the character, not its binding (f then f, f then 3)", () => {
    expect(last(feed(make(), "visual", "f f"))).toEqual({
      kind: "action",
      action: { id: "caret.find_forward", char: "f" },
    });
    expect(last(feed(make(), "visual", "f 3"))).toEqual({
      kind: "action",
      action: { id: "caret.find_forward", char: "3" },
    });
  });

  test("a count before f is kept", () => {
    expect(last(feed(make(), "visual", "2 f a"))).toEqual({
      kind: "action",
      action: { id: "caret.find_forward", char: "a", count: 2 },
    });
  });

  test("Esc or a key that is no character cancels the pending f", () => {
    const d = make();
    expect(last(feed(d, "visual", "f esc"))).toEqual({ kind: "cancel" });
    expect(d.pending()).toEqual([]);
    expect(last(feed(d, "visual", "f enter"))).toEqual({ kind: "cancel" });
    expect(last(feed(d, "visual", "f ctrl+x"))).toEqual({ kind: "cancel" });
    expect(last(feed(d, "visual", "l"))).toEqual({
      kind: "action",
      action: { id: "caret.right" },
    });
  });

  test("flush drops a pending f", () => {
    const d = make();
    d.dispatch("visual", parseKey("f"));
    expect(d.flush()).toEqual({ kind: "cancel" });
    expect(d.pending()).toEqual([]);
  });

  test("a count repeats the new motions", () => {
    expect(last(feed(make(), "visual", "3 e"))).toEqual({
      kind: "action",
      action: { id: "caret.word_end", count: 3 },
    });
    expect(last(feed(make(), "visual", "5 j"))).toEqual({
      kind: "action",
      action: { id: "caret.down", count: 5 },
    });
  });

  test("f in normal mode is still hints", () => {
    expect(feed(make(), "normal", "f")[0]).toEqual({
      kind: "action",
      action: { id: "hint.follow" },
    });
  });
});

// docs/specs/copy-link-url.md decision 11: g already starts gg and ge, so y does not wait.
describe("gy copies a link's URL (docs/specs/copy-link-url.md)", () => {
  test.each(["normal", "visual", "element"] as const)("gy in %s mode runs link.yank", (mode) => {
    expect(last(feed(make(), mode, "g y"))).toEqual({
      kind: "action",
      action: { id: "link.yank" },
    });
  });

  test("y in copy mode still runs at once", () => {
    expect(feed(make(), "visual", "y")[0]).toEqual({
      kind: "action",
      action: { id: "selection.yank" },
    });
  });
});

describe("element focus keys (docs/specs/element-focus.md, decision 7)", () => {
  test.each([
    ["v", "element.visual"],
    ["V", "element.visual_line"],
    ["y", "element.yank"],
    ["+", "element.parent"],
    ["-", "element.child"],
    ["j", "element.next"],
    ["k", "element.prev"],
    ["F", "hint.element"],
    ["esc", "mode.normal"],
  ])("%s in element mode runs %s", (keys, id) => {
    expect(last(feed(make(), "element", keys))).toEqual({ kind: "action", action: { id } });
  });

  test.each([
    ["3 j", "element.next", 3],
    ["2 k", "element.prev", 2],
    ["2 +", "element.parent", 2],
    ["4 -", "element.child", 4],
  ])("a count: %s runs %s %d times", (keys, id, count) => {
    expect(last(feed(make(), "element", keys))).toEqual({
      kind: "action",
      action: { id, count },
    });
  });

  test("F in normal mode starts element focus; gF opens a link in a background tab (decision 2)", () => {
    expect(last(feed(make(), "normal", "F"))).toEqual({
      kind: "action",
      action: { id: "hint.element" },
    });
    expect(last(feed(make(), "normal", "g F"))).toEqual({
      kind: "action",
      action: { id: "hint.follow_new_tab" },
    });
    expect(last(feed(make(), "normal", "f"))).toEqual({
      kind: "action",
      action: { id: "hint.follow" },
    });
  });

  test("a config.toml that binds F to background-tab hints keeps it", () => {
    const d = make({ modal: { normal: { F: "hint.follow_new_tab" } } });
    expect(last(feed(d, "normal", "F"))).toEqual({
      kind: "action",
      action: { id: "hint.follow_new_tab" },
    });
    expect(last(feed(d, "normal", "g F"))).toEqual({
      kind: "action",
      action: { id: "hint.follow_new_tab" },
    });
  });

  test("another plain key is no binding there (the host consumes it); chords keep theirs", () => {
    expect(last(feed(make(), "element", "x"))).toEqual({ kind: "pass" });
    expect(last(feed(make(), "element", "ctrl+b ?"))).toEqual({
      kind: "action",
      action: { id: "help.show" },
    });
  });
});

// Issue #2615: tmux's prefix ; (last pane) and last-window, Vim's alternate buffer, for tabs.
describe("ctrl+b ; goes back to the previously used tab", () => {
  test.each(["normal", "insert", "visual"] as const)("in %s mode", (mode) => {
    expect(last(feed(make(), mode, "ctrl+b ;"))).toEqual({
      kind: "action",
      action: { id: "tab.alternate" },
    });
  });
});

// Workspaces as Vim buffers: ctrl+^ (ctrl+6) for the alternate, ]w / [w to step, and the
// prefix forms that work in every mode.
describe("workspace keys like Vim's buffer keys", () => {
  const action = (mode: Mode, keys: string) => last(feed(make(), mode, keys));
  const alternate = { kind: "action", action: { id: "workspace.last" } };

  const alternates: Array<[Mode, string]> = [
    ["normal", "ctrl+^"],
    ["normal", "ctrl+6"],
    ["normal", "ctrl+b ^"],
    ["normal", "ctrl+b ctrl+6"],
    ["insert", "ctrl+b ^"],
    ["insert", "ctrl+b ctrl+6"],
  ];
  test.each(alternates)("%s: %s goes to the alternate workspace", (mode, keys) => {
    expect(action(mode, keys)).toEqual(alternate);
  });

  test("ctrl+^ and ctrl+6 stay the page's in insert mode", () => {
    expect(action("insert", "ctrl+^")).toEqual({ kind: "pass" });
    expect(action("insert", "ctrl+6")).toEqual({ kind: "pass" });
  });

  test("] w and [ w step through the workspaces in normal mode", () => {
    expect(feed(make(), "normal", "] w")).toEqual([
      { kind: "pending" },
      { kind: "action", action: { id: "workspace.next" } },
    ]);
    expect(action("normal", "[ w")).toEqual({
      kind: "action",
      action: { id: "workspace.previous" },
    });
    expect(action("insert", "]")).toEqual({ kind: "pass" });
  });

  /** A GTK keydown: `key` typed on physical key `code`. */
  const ev = (
    key: string,
    code: string,
    { altGraph = false, ...mods }: Record<string, boolean> = {},
  ) => ({
    key,
    code,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...mods,
    getModifierState: (m: string) => m === "AltGraph" && altGraph,
  });

  test("the keydowns US and Finnish layouts send reach the same actions", () => {
    const d = make();
    const press = (e: ReturnType<typeof ev>) => d.dispatch("normal", made(chordFromEvent(e)));
    // US: ctrl+shift+6 is "^" with shift (GTK keeps the shifted keyval under ctrl).
    expect(press(ev("^", "Digit6", { ctrlKey: true, shiftKey: true }))).toEqual(alternate);
    // Any layout: ctrl+6 is "6".
    expect(press(ev("6", "Digit6", { ctrlKey: true }))).toEqual(alternate);
    // Finnish: ] and [ are AltGr+9 and AltGr+8.
    expect(press(ev("]", "Digit9", { altGraph: true }))).toEqual({ kind: "pending" });
    expect(press(ev("w", "KeyW"))).toEqual({ kind: "action", action: { id: "workspace.next" } });
    expect(press(ev("[", "Digit8", { altGraph: true }))).toEqual({ kind: "pending" });
    expect(press(ev("w", "KeyW"))).toEqual({
      kind: "action",
      action: { id: "workspace.previous" },
    });
    // Finnish ^ is a dead key: GTK reports key "Dead" (NativeKeyToDOMKeyName.inc), no chord.
    expect(chordFromEvent(ev("Dead", "BracketRight", { ctrlKey: true, shiftKey: true }))).toBe(
      null,
    );
  });

  test("config.toml rebinds them like any other key", () => {
    const d = make({
      keys: { last_workspace: "prefix+tab" },
      modal: { normal: { "<C-^>": "tab.next", gb: "last_workspace" } },
    });
    expect(last(feed(d, "normal", "ctrl+b tab"))).toEqual(alternate);
    expect(last(feed(d, "normal", "ctrl+^"))).toEqual({
      kind: "action",
      action: { id: "tab.next" },
    });
    expect(last(feed(d, "normal", "g b"))).toEqual(alternate);
  });
});

// Key-to-action is gated at 10 % against the bench baseline (docs/runbook/ci-bench-baseline.md
// "Bench baseline"):
// the trie and the mode and context checks are per mode and context, not per key.
describe("dispatcher hot path", () => {
  test("the trie is looked up when the mode or context changes, not on every key", () => {
    const keymap = compileKeymap();
    const lookups: string[] = [];
    const d = createDispatcher({
      ...keymap,
      trie: (mode, context) => {
        lookups.push(`${mode}/${context ?? "page"}`);
        return keymap.trie(mode, context);
      },
    });
    feed(d, "normal", "j g t 5 j ctrl+b c");
    expect(lookups).toEqual(["normal/page"]);
    feed(d, "insert", "ctrl+b c");
    d.dispatch("normal", parseKey("j"), "pdf");
    d.dispatch("normal", parseKey("j"), "pdf");
    expect(lookups).toEqual(["normal/page", "insert/page", "normal/pdf"]);
  });

  test("an unknown mode or context is rejected after a valid key too", () => {
    const d = make();
    feed(d, "normal", "j");
    expect(() => d.dispatch("bogus" as any, parseKey("j"))).toThrow(/unknown mode/);
    expect(() => d.dispatch("normal", parseKey("j"), "nope" as any)).toThrow(/unknown context/);
    expect(d.dispatch("normal", parseKey("j"))).toEqual({
      kind: "action",
      action: { id: "scroll.down" },
    });
  });
});

describe("dispatcher: the pending buffer", () => {
  test("a new dispatcher has nothing pending", () => {
    expect(make().pending()).toEqual([]);
  });

  test("an unbound function key is not a count digit", () => {
    const d = make();
    expect(d.dispatch("normal", parseKey("f1"))).toEqual({ kind: "pass" });
    expect(d.pending()).toEqual([]);
  });

  test("a count cancelled by an unbound key leaves no count for the next key", () => {
    const d = make();
    expect(last(feed(d, "normal", "3 z"))).toEqual({ kind: "cancel" });
    expect(d.dispatch("normal", parseKey("j"))).toStrictEqual({
      kind: "action",
      action: { id: "scroll.down" },
    });
  });

  test("flush on a lone count cancels it", () => {
    const d = make();
    feed(d, "normal", "3");
    expect(d.flush()).toEqual({ kind: "cancel" });
    expect(d.pending()).toEqual([]);
  });

  test("an action carries only the fields it has", () => {
    const d = make();
    const r = d.dispatch("normal", parseKey("j"));
    expect(r).toStrictEqual({ kind: "action", action: { id: "scroll.down" } });
  });

  test("a : binding carries its command line", () => {
    const d = make({ modal: { normal: { gd: ":firefox Tools:Downloads" } } });
    expect(last(feed(d, "normal", "g d"))).toStrictEqual({
      kind: "action",
      action: { id: "cmdline.run", line: "firefox Tools:Downloads" },
    });
  });
});

// docs/specs/keyboard-logins.md I7: an `[addons.keys]` binding's action carries its add-on target,
// copied from the definition as a `:` binding's line is.
describe("dispatcher: an add-on target", () => {
  const keymapWith = (def: ActionDef): Keymap => {
    const node: TrieNode = { children: new Map(), action: def, label: "u" };
    const root: TrieNode = { children: new Map([["u", node]]), label: "" };
    return { trie: () => root, unbinds: () => false } as unknown as Keymap;
  };

  test("the addon field of a definition reaches the action", () => {
    const d = createDispatcher(
      keymapWith({
        name: "addon:uBlock0@raymondhill.net",
        id: "addons.run",
        group: "Add-ons",
        description: "Open the popup of uBlock0@raymondhill.net",
        addon: { id: "uBlock0@raymondhill.net", command: null },
      }),
    );
    expect(d.dispatch("normal", parseKey("u"))).toStrictEqual({
      kind: "action",
      action: { id: "addons.run", addon: { id: "uBlock0@raymondhill.net", command: null } },
    });
  });

  test("a command target keeps its command", () => {
    const addon = { id: "keepassxc-browser@keepassxc.org", command: "show_password_generator" };
    const d = createDispatcher(
      keymapWith({ name: "addon:k", id: "addons.run", group: "Add-ons", description: "", addon }),
    );
    expect(d.dispatch("normal", parseKey("u"))).toStrictEqual({
      kind: "action",
      action: { id: "addons.run", addon },
    });
  });
});

describe("dispatcher: Esc while something is pending", () => {
  const d = () =>
    make({
      modal: {
        normal: {
          g: "tab.new",
          "g<C-Esc>": "scroll.top",
          "g<A-Esc>": "scroll.bottom",
          "g<S-Esc>": "scroll.down",
          "g<D-Esc>": "scroll.up",
        },
      },
    });

  test("Esc after a prefix that is itself a binding cancels rather than running it", () => {
    expect(last(feed(d(), "normal", "g esc"))).toEqual({ kind: "cancel" });
  });

  test("Esc after a count cancels rather than running Esc's binding with the count", () => {
    const dd = make();
    expect(last(feed(dd, "normal", "3 esc"))).toEqual({ kind: "cancel" });
    expect(dd.pending()).toEqual([]);
  });

  test.each([
    ["ctrl+esc", "scroll.top"],
    ["alt+esc", "scroll.bottom"],
    ["shift+esc", "scroll.down"],
    ["meta+esc", "scroll.up"],
  ])("Esc with a modifier (%s) is an ordinary key that continues the sequence", (key, id) => {
    expect(last(feed(d(), "normal", `g ${key}`))).toEqual({ kind: "action", action: { id } });
  });
});

describe("dispatcher: a prefix that also takes a character", () => {
  const d = () => make({ modal: { normal: { f: "caret.find_forward", fz: "tab.new" } } });

  test("a key that continues the sequence runs the longer binding", () => {
    expect(last(feed(d(), "normal", "f z"))).toEqual({
      kind: "action",
      action: { id: "tab.new" },
    });
  });

  test("any other typed key is the character", () => {
    expect(last(feed(d(), "normal", "f x"))).toStrictEqual({
      kind: "action",
      action: { id: "caret.find_forward", char: "x" },
    });
  });

  test("a key that types no character cancels", () => {
    const dd = d();
    expect(last(feed(dd, "normal", "f ctrl+x"))).toEqual({ kind: "cancel" });
    expect(dd.pending()).toEqual([]);
  });
});
