// docs/specs/tutor.md, Delivery 1 and the lessons after it: the lesson table of lessons 1 to 14, the keys its text names
// filled per action and mode from the keymap in force (decision 6), the tmux lines shown only
// while their keys are the defaults (behaviour 10), the checks as pure reducers over observed
// state (decision 10), and the progress pref's value (decision 13).
import { describe, expect, test } from "vitest";
import {
  COPY_BLOCK,
  COPY_WORD,
  FIND_WORD,
  GUIDE_URL,
  HALVES,
  KEYS_EXAMPLE,
  LESSONS,
  NO_CHECK,
  askLesson,
  backLine,
  checkLesson,
  fillTutorText,
  formatDone,
  lessonDone,
  lessonText,
  modeKeys,
  parseDone,
  startLesson,
  strayLine,
  strayPane,
  takeLesson,
  taughtKeys,
  tmuxLines,
  tutorLesson,
} from "../src/system/tutor.ts";
import { stepKeys } from "../src/system/setup-steps.ts";
import { compileKeymap } from "../src/keys/keymap.ts";
import { getAction } from "../src/keys/actions.ts";
import { COMMANDS } from "../src/keys/cmdline.ts";
import { MODES } from "../src/keys/modes.ts";
import { parseConfig } from "../src/config/config.ts";
import { MAC_KEYS } from "../src/config/defaults.ts";
import { parseBinding } from "../src/keys/keys.ts";

import type { Keymap } from "../src/keys/keymap.ts";
import type { TutorCheck, TutorLesson, TutorObservation } from "../src/system/tutor.ts";

const linux = compileKeymap();
const mac = compileKeymap({}, { mac: true });
/** Another prefix, a taught key rebound, a Vim-style alias unbound and an action with no key. */
const remapped = compileKeymap({
  keys: {
    prefix: "ctrl+a",
    scroll_down: ["e"],
    workspace_picker: [],
  },
  unbind: { normal: ["t", "j"] },
});
const KEYMAPS: [string, Keymap][] = [
  ["linux", linux],
  ["macOS", mac],
  ["remapped", remapped],
];

const lesson = (n: number) => LESSONS[n - 1] as TutorLesson;
const kbds = (html: string) => [...html.matchAll(/<kbd>([^<]*)<\/kbd>/g)].map((m) => m[1] ?? "");
const allText = (l: TutorLesson) => [
  l.goal,
  ...l.steps.map((s) => s.text),
  ...l.notes,
  ...(l.tmux ? [l.tmux.tmux, l.tmux.plain] : []),
];
const keysPlaceholders = (text: string) =>
  [...text.matchAll(/\{keys:([a-z_0-9]+)\}/g)].map((m) => m[1] ?? "");
const keyPlaceholders = (text: string) =>
  [...text.matchAll(/\{key:([a-z_0-9]+):([^}]+)\}/g)].map((m) => [m[1] ?? "", m[2] ?? ""]);
/** A `<kbd>`'s key is a binding the notation parser reads (`gg` is a run of two chords). */
const parses = (key: string) => {
  try {
    return parseBinding(key).length > 0;
  } catch {
    return false;
  }
};

/** Runs observations through one lesson's check from the start. */
const run = (n: number, observations: readonly TutorObservation[], from: TutorCheck = NO_CHECK) =>
  observations.reduce((state, obs) => checkLesson(lesson(n), state, obs), from);

type PanesObs = Extract<TutorObservation, { kind: "panes" }>;
/**
 * A panes observation: the tutorial's workspace has `tabs`, and its split `panes` panes, the
 * tutorial's and others' (none with one pane), unless `shown` names them.
 */
const pane = ({ panes = 1, ...over }: Partial<PanesObs> & { panes?: number } = {}) =>
  ({
    kind: "panes",
    tabs: ["tutor"],
    self: "tutor",
    shown: panes > 1 ? ["tutor", ...Array.from({ length: panes - 1 }, (_, i) => `pane${i}`)] : [],
    layout: "",
    zoomed: false,
    back: null,
    ...over,
  }) as const satisfies TutorObservation;

/**
 * A workspaces observation by id: the window has `workspaces`, `workspace` shown under its id as
 * its name, no picker, and the tutorial selected while `main` shows.
 */
const ws = (over: Partial<Extract<TutorObservation, { kind: "workspaces" }>> = {}) =>
  ({
    kind: "workspaces",
    workspaces: ["main"],
    workspace: over.workspace ?? "main",
    name: over.workspace ?? "main",
    picker: false,
    agent: null,
    tutorial: (over.workspace ?? "main") === "main",
    ...over,
  }) as const satisfies TutorObservation;

/**
 * A tabs observation: the tutorial's workspace has `ids`, `selected` shown, and the tutorial is
 * shown in a split of `shown` ([] without one).
 */
const tabs = (ids: readonly string[], selected = "tutor", shown: readonly string[] = []) =>
  ({ kind: "tabs", tabs: ids, selected, shown }) as const satisfies TutorObservation;

/** For each lesson, observations of its result, in the order a reader makes them. */
const WALKS: Record<number, TutorObservation[]> = {
  1: [
    { kind: "scroll", top: false, bottom: false },
    { kind: "scroll", top: false, bottom: true },
    { kind: "scroll", top: true, bottom: false },
  ],
  2: [
    { kind: "hash", hash: "#tutor-target-1", traversal: false },
    { kind: "hash", hash: "#lesson-2", traversal: true },
  ],
  3: [
    { kind: "mode", mode: "insert" },
    { kind: "field", text: "hello" },
    { kind: "mode", mode: "normal" },
  ],
  4: [
    { kind: "focus", on: "urlbar" },
    { kind: "focus", on: "page" },
    { kind: "opened", lesson: 5 },
  ],
  5: [
    { kind: "keylist", open: true, filtered: false },
    { kind: "keylist", open: true, filtered: true },
    { kind: "keylist", open: false, filtered: false },
  ],
  6: [
    tabs(["a", "tutor", "b"]),
    tabs(["a", "tutor", "b", "new"], "new"),
    tabs(["a", "tutor", "b", "new"], "b"),
    tabs(["a", "tutor", "b", "new"], "new"),
    tabs(["a", "tutor", "b"], "b"),
  ],
  7: [
    pane({ tabs: ["a", "tutor"] }),
    pane({ tabs: ["a", "tutor", "p1"], panes: 2 }),
    pane({ tabs: ["a", "tutor", "p1", "p2"], panes: 3 }),
    pane({ tabs: ["a", "tutor", "p1", "p2"], panes: 3, zoomed: true }),
    pane({ tabs: ["a", "tutor", "p1", "p2"], panes: 3 }),
    pane({ tabs: ["a", "tutor", "p1", "p2"], panes: 3, layout: "columns" }),
    pane({ tabs: ["a", "tutor", "p2"], panes: 2, layout: "columns" }),
    pane({ tabs: ["a", "tutor"], panes: 1, layout: "columns" }),
  ],
  8: [
    ws({ workspaces: ["main", "work"] }),
    ws({ workspaces: ["main", "work", "practice"], workspace: "practice" }),
    ws({ workspaces: ["main", "work", "practice"] }),
    ws({ workspaces: ["main", "work", "practice"], workspace: "practice" }),
    ws({ workspaces: ["main", "work", "practice"] }),
    ws({ workspaces: ["main", "work", "practice"], picker: true }),
    ws({ workspaces: ["main", "work", "practice"] }),
    ws({ workspaces: ["main", "work"] }),
  ],
  9: [
    { kind: "selection", match: null, empty: true },
    { kind: "selection", match: 1, empty: false },
    { kind: "selection", match: 2, empty: false },
    { kind: "selection", match: 1, empty: false },
    { kind: "selection", match: null, empty: true },
  ],
  10: [
    { kind: "paste", text: "about:vimma-tutor#lesson-10" },
    { kind: "paste", text: `about:vimma-tutor#lesson-10 ${COPY_BLOCK}` },
    { kind: "paste", text: `about:vimma-tutor#lesson-10 ${COPY_BLOCK} ${COPY_WORD}` },
  ],
  11: [
    { kind: "panel", side: false, bookmarks: false },
    { kind: "panel", side: true, bookmarks: false },
    { kind: "panel", side: false, bookmarks: false },
    { kind: "panel", side: false, bookmarks: true },
    { kind: "panel", side: false, bookmarks: false },
  ],
};

describe("the lessons (Behaviour, the lessons of the first version)", () => {
  test("fourteen lessons: two halves, the first day's and the reading, in the spec's order", () => {
    expect(LESSONS.map((l) => [l.n, l.half, l.title])).toEqual([
      [1, "page", "Move"],
      [2, "page", "Follow a link"],
      [3, "page", "Type, and get unstuck"],
      [4, "page", "Go somewhere"],
      [5, "window", "The prefix, and every other key"],
      [6, "window", "Tabs, as tmux windows"],
      [7, "window", "Panes"],
      [8, "window", "Workspaces, as tmux sessions"],
      [9, "day", "Find"],
      [10, "day", "Copy"],
      [11, "day", "The side panel and bookmarks"],
      [12, "reading", "Your keys"],
      [13, "reading", "Colours"],
      [14, "reading", "Where next"],
    ]);
    expect(HALVES).toEqual({
      page: "On the page: Vim-style keys",
      window: "In the window: tmux-style keys",
      day: "Every day: find, copy, the side panel and bookmarks",
      reading: "To read: your keys, colours and where next",
    });
  });

  test("the keys each lesson teaches, by action and mode", () => {
    expect(LESSONS.map((l) => l.keys.map((k) => `${k.action} [${k.mode}]`))).toEqual([
      [
        "scroll_down [normal]",
        "scroll_up [normal]",
        "scroll_half_down [normal]",
        "scroll_half_up [normal]",
        "scroll_bottom [normal]",
        "scroll_top [normal]",
      ],
      [
        "follow_link [normal]",
        "hint_cancel [hint]",
        "history_back [normal]",
        "history_forward [normal]",
      ],
      [
        "focus_input [normal]",
        "follow_link [normal]",
        "normal_mode [insert]",
        "insert_mode [normal]",
      ],
      ["focus_urlbar [normal]", "normal_mode [insert]", "command_line [normal]"],
      ["show_keybinds [normal]", "help_filter [help]", "help_close [help]"],
      [
        "new_tab [normal]",
        "previous_tab [normal]",
        "next_tab [normal]",
        "select_tab_1 [normal]",
        "select_tab_9 [normal]",
        "close_tab [normal]",
      ],
      [
        "new_pane [normal]",
        "split_vertical [normal]",
        "split_horizontal [normal]",
        "focus_pane_left [normal]",
        "focus_pane_down [normal]",
        "focus_pane_up [normal]",
        "focus_pane_right [normal]",
        "zoom [normal]",
        "next_layout [normal]",
        "close_tab [normal]",
        "break_pane [normal]",
      ],
      [
        "new_workspace [normal]",
        "last_workspace [normal]",
        "next_workspace [normal]",
        "previous_workspace [normal]",
        "workspace_picker [normal]",
      ],
      [
        "find_forward [normal]",
        "find_next [normal]",
        "find_previous [normal]",
        "find_backward [normal]",
        "live_grep [normal]",
      ],
      [
        "yank_url [normal]",
        "follow_link [normal]",
        "normal_mode [insert]",
        "focus_element [normal]",
        "element_yank [element]",
        "copy_mode_select [normal]",
        "caret_down [visual]",
        "caret_line_start [visual]",
        "select_inner_word [visual]",
        "yank_selection [visual]",
      ],
      [
        "toggle_sidebar [normal]",
        "panel_down [panel]",
        "panel_up [panel]",
        "panel_open [panel]",
        "panel_close [panel]",
        "toggle_bookmarks [normal]",
        "bookmarks_expand [panel]",
        "bookmarks_collapse [panel]",
        "add_bookmark [normal]",
      ],
      ["edit_config [normal]", "show_keybinds [normal]", "reload_config [normal]"],
      ["theme_appearance [normal]"],
      [
        "setup [normal]",
        "whats_new [normal]",
        "check_updates [normal]",
        "login_fill [normal]",
        "downloads_picker [normal]",
        "mcp_command [normal]",
        "agent_chat [normal]",
      ],
    ]);
  });

  test("every action a lesson names exists in actions.ts", () => {
    for (const l of LESSONS) {
      const named = [
        ...l.keys.map((k) => k.action),
        ...allText(l).flatMap(keysPlaceholders),
        ...allText(l).flatMap((t) => keyPlaceholders(t).map(([a]) => a ?? "")),
      ];
      for (const action of named) expect(getAction(action), `${l.n}: ${action}`).toBeDefined();
      for (const k of l.keys) expect(MODES, `${l.n}: ${k.action}`).toContain(k.mode);
    }
  });

  test("a {keys:} placeholder names an action its lesson teaches", () => {
    for (const l of LESSONS) {
      const taught = l.keys.map((k) => k.action);
      for (const a of allText(l).flatMap(keysPlaceholders)) expect(taught, `${l.n}`).toContain(a);
    }
  });

  test("the goal and the steps name no key that may be hidden: only notes and tmux lines do", () => {
    for (const l of LESSONS) {
      for (const t of [l.goal, ...l.steps.map((s) => s.text)]) {
        expect(keyPlaceholders(t), `${l.n}: ${t}`).toEqual([]);
      }
    }
  });

  test("every command a lesson names is a command of the command line", () => {
    const names = new Set(COMMANDS.map((c) => c.name));
    for (const l of LESSONS) for (const c of l.commands) expect(names, `${l.n}`).toContain(c);
    expect(LESSONS.flatMap((l) => l.commands)).toEqual([
      "open",
      "tabnew",
      "wsnew",
      "wsdelete",
      "theme",
    ]);
  });

  test("lessons 5 to 8 have a tmux line and a line for everyone else; the others have none", () => {
    expect(LESSONS.map((l) => l.tmux !== null)).toEqual([
      false,
      false,
      false,
      false,
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  test("the spec's sentences are in the lessons that must say them", () => {
    const text = (n: number) => lessonText(lesson(n), linux);
    const flat = (n: number) => {
      const t = text(n);
      return [t.goal, ...t.steps.map((s) => s.text), ...t.notes].join("\n");
    };
    expect(flat(1)).toMatch(/do not delete or undo/);
    expect(flat(2)).toMatch(/<kbd>gF<\/kbd> opens a link to another web page in a new tab/);
    expect(flat(2)).toMatch(/practice links here are for <kbd>f<\/kbd>/);
    expect(flat(2)).toMatch(/<kbd>F<\/kbd> focuses/);
    expect(flat(2)).toMatch(/hidden from screen readers/);
    expect(flat(3)).toMatch(/When keys do nothing, press <kbd>esc<\/kbd>/);
    expect(flat(4)).toMatch(/No key is bound to <kbd>o<\/kbd>/);
    expect(flat(4)).toMatch(/<code>:tutor 5<\/code>/);
    expect(flat(5)).toMatch(/no timeout/);
    expect(flat(5)).toMatch(/<kbd>\?<\/kbd> alone searches backwards/);
    expect(flat(6)).toMatch(/<code>:tutor 6<\/code> comes back to this lesson from anywhere/);
    expect(flat(7)).toMatch(/keeps its tab open/);
    expect(flat(7)).toMatch(/<kbd>ctrl\+b enter<\/kbd> splits the focused pane along its longer/);
    expect(flat(8)).toMatch(/A private window has no workspaces to practise with/);
    expect(flat(8)).toMatch(/<code>agent<\/code> row is the agent workspace/);
    expect(flat(9)).toMatch(new RegExp(`<code>${FIND_WORD}</code>`));
    expect(flat(9)).toMatch(/<kbd>enter<\/kbd>/);
    expect(flat(9)).toMatch(/<kbd>esc<\/kbd>/);
    expect(flat(9)).toMatch(/<kbd>ctrl\+b f g<\/kbd> searches the text of every tab/);
    expect(flat(10)).toMatch(/<kbd>yy<\/kbd>/);
    expect(flat(10)).toMatch(/<kbd>F<\/kbd>.*<kbd>y<\/kbd>/);
    expect(flat(10)).toMatch(/<kbd>v<\/kbd>/);
    expect(flat(10)).toMatch(new RegExp(`<code>${COPY_WORD}</code>`));
    expect(flat(10)).toMatch(/never reads the clipboard/);
    expect(flat(11)).toMatch(/<kbd>ctrl\+b b<\/kbd>/);
    expect(flat(11)).toMatch(/<kbd>ctrl\+b shift\+b<\/kbd>/);
    expect(flat(11)).toMatch(/<kbd>ctrl\+b a<\/kbd> bookmarks the page/);
    expect(flat(11)).toMatch(/leaves none behind/);
    expect(flat(11)).toMatch(/a click into the page closes it/);
    // Behaviour 28: the reading lessons, which describe and ask for no change (decision 29).
    expect(flat(12)).toMatch(/<code>~\/\.config\/vimma\/config\.toml<\/code>/);
    expect(flat(12)).toMatch(/<code>:config<\/code> opens it in a tab/);
    expect(flat(12)).toMatch(/<code>\[keys\]<\/code>/);
    expect(flat(12)).toMatch(/<code>:source<\/code> reads it at once/);
    expect(flat(12)).toMatch(/<kbd>ctrl\+b \?<\/kbd>/);
    expect(flat(12)).toMatch(/This page never changes the file/);
    expect(flat(13)).toMatch(/<code>:theme dark<\/code>/);
    expect(flat(13)).toMatch(/<code>:theme system<\/code> follows the system again/);
    expect(flat(13)).toMatch(/<code>\[theme\]<\/code>/);
    expect(flat(13)).toMatch(/Omarchy/);
    expect(flat(13)).toMatch(/This page changes no colour/);
    expect(flat(14)).toMatch(/<code>:setup<\/code>/);
    expect(flat(14)).toMatch(/<code>:whatsnew<\/code>/);
    expect(flat(14)).toMatch(/<code>:update<\/code>/);
    expect(flat(14)).toMatch(/<kbd>gl<\/kbd> fills/);
    expect(flat(14)).toMatch(/<kbd>ctrl\+b d<\/kbd> lists/);
    expect(flat(14)).toMatch(/<code>:mcp<\/code>/);
    expect(flat(14)).toMatch(/<kbd>ctrl\+b i<\/kbd>/);
    expect(flat(14)).toMatch(/the guide/);
  });

  test("the reading lessons have no steps, so no check: they are read, never ticked", () => {
    for (const n of [12, 13, 14]) {
      expect(lesson(n).steps, `${n}`).toEqual([]);
      expect(lessonText(lesson(n), linux).steps, `${n}`).toEqual([]);
      expect(lessonDone(lesson(n), NO_CHECK), `${n}`).toBe(false);
      const all = Object.values(WALKS).flat();
      expect(run(n, all), `${n}`).toBe(NO_CHECK);
    }
  });

  test("agents get two lines, in the last reading lesson only (decision 14)", () => {
    const agents = (n: number) =>
      lessonText(lesson(n), linux).notes.filter((t) => /agent/i.test(t));
    expect(agents(14)).toHaveLength(2);
    for (const n of [12, 13]) expect(agents(n), `${n}`).toEqual([]);
  });

  test("lesson 12's [keys] example is a config.toml that loads and binds what it says", () => {
    const { keymap, errors, warnings } = parseConfig(KEYS_EXAMPLE);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    if (!keymap) return expect.unreachable();
    expect(fillTutorText(lesson(12), "{prefix}", keymap)).toBe("<kbd>ctrl+a</kbd>");
    expect(modeKeys(keymap, "toggle_sidebar", "normal")).toEqual(["ctrl+a b", "space n"]);
    expect(KEYS_EXAMPLE).toMatch(/^\[keys\]\n/);
  });

  test("the guide is the page's one address out of the browser (behaviour 17)", () => {
    expect(GUIDE_URL).toBe("https://github.com/vimma-browser/vimma/blob/main/docs/guide.md");
  });
});

describe("the keys in force (decision 6, behaviour 10)", () => {
  test("a key of another mode is filled from that mode, where stepKeys has none", () => {
    expect(stepKeys(linux, "help_close")).toEqual([]);
    expect(modeKeys(linux, "help_close", "help")).toEqual(["esc", "q"]);
    expect(modeKeys(linux, "help_filter", "help")).toEqual(["/"]);
    expect(modeKeys(linux, "hint_cancel", "hint")).toEqual(["esc"]);
    expect(modeKeys(linux, "normal_mode", "insert")).toEqual(["esc"]);
    expect(modeKeys(linux, "normal_mode", "normal")).toEqual([]);
  });

  test.each(KEYMAPS)("normal mode's keys are stepKeys' (%s)", (_, keymap) => {
    for (const l of LESSONS) {
      for (const k of l.keys.filter((x) => x.mode === "normal")) {
        // But for a key that ends in " [" (copy_mode's prefix+[), which stepKeys takes for a
        // mode's tag, as modeKeys says.
        const keys = modeKeys(keymap, k.action, "normal").filter((key) => !key.endsWith(" ["));
        expect(keys, k.action).toEqual(stepKeys(keymap, k.action));
      }
    }
    expect(modeKeys(keymap, "copy_mode", "normal")).toContain(
      `${keymap === remapped ? "ctrl+a" : "ctrl+b"} [`,
    );
  });

  test("a key rebound in insert mode shows as bound", () => {
    const own = compileKeymap({ modal: { insert: { "<C-c>": "mode.normal" } } });
    expect(modeKeys(own, "normal_mode", "insert")).toEqual(["esc", "ctrl+c"]);
  });

  test("an action of another mode with no key is named, not given a command", () => {
    // Not a way out, which a config cannot leave without a key (unbind-all behaviour 6).
    const own = compileKeymap({ unbind: { visual: ["y"] } });
    expect(fillTutorText(lesson(10), "{keys:yank_selection}", own)).toBe(
      "<code>yank_selection</code> (no key)",
    );
  });

  test("a normal-mode action with no key and no command is named, not given a command", () => {
    const own = compileKeymap({ unbind: { normal: ["gi"] } });
    expect(fillTutorText(lesson(3), "{keys:focus_input}", own)).toBe(
      "<code>focus_input</code> (no key)",
    );
  });

  test("a line saying a key is free shows only while normal mode leaves it free", () => {
    expect(fillTutorText(lesson(4), "{free:o} is free", linux)).toBe("<kbd>o</kbd> is free");
    const own = compileKeymap({ modal: { normal: { o: "urlbar.focus" } } });
    expect(fillTutorText(lesson(4), "{free:o} is free", own)).toBeNull();
    expect(lessonText(lesson(4), own).notes.join("\n")).not.toMatch(/<kbd>o<\/kbd>/);
  });

  test("the rules every reader needs stay under a remap: the count and esc", () => {
    const own = compileKeymap({
      unbind: { normal: ["j"], insert: ["<Esc>"] },
      modal: { insert: { "<C-c>": "mode.normal" } },
    });
    expect(lessonText(lesson(1), own).notes.join("\n")).toMatch(/A count/);
    expect(lessonText(lesson(3), own).notes.join("\n")).toMatch(/When keys do nothing/);
  });

  test("a [keys] binding counts in each mode it works in", () => {
    expect(modeKeys(linux, "show_keybinds", "help")).toEqual(["ctrl+b ?"]);
    expect(modeKeys(linux, "new_tab", "insert")).toEqual(["ctrl+b c", "ctrl+t"]);
  });

  test("a modal binding rebound in its mode shows as bound", () => {
    const own = compileKeymap({ modal: { help: { x: "help.close" } } });
    expect(modeKeys(own, "help_close", "help")).toContain("x");
  });

  test("the taught keys show while in force; otherwise every key in force", () => {
    const k = (n: number, action: string) =>
      lesson(n).keys.find((x) => x.action === action) ?? expect.unreachable();
    expect(taughtKeys(linux, k(1, "scroll_down"))).toEqual(["j"]);
    expect(taughtKeys(linux, k(2, "history_back"))).toEqual(["H"]);
    expect(taughtKeys(linux, k(4, "focus_urlbar"))).toEqual(["I", "ctrl+l"]);
    expect(taughtKeys(linux, k(5, "help_close"))).toEqual(["q", "esc"]);
    expect(taughtKeys(linux, k(8, "last_workspace"))).toEqual(["ctrl+^"]);
    expect(taughtKeys(linux, k(9, "live_grep"))).toEqual(["ctrl+b f g"]);
    expect(taughtKeys(linux, k(10, "element_yank"))).toEqual(["y"]);
    expect(taughtKeys(linux, k(10, "select_inner_word"))).toEqual(["iw"]);
    expect(taughtKeys(linux, k(10, "yank_url"))).toEqual(["yy"]);
    expect(taughtKeys(linux, k(11, "toggle_sidebar"))).toEqual(["ctrl+b b"]);
    expect(taughtKeys(linux, k(11, "panel_close"))).toEqual(["esc"]);
    expect(taughtKeys(linux, k(11, "panel_open"))).toEqual(["enter"]);
    expect(taughtKeys(remapped, k(11, "toggle_bookmarks"))).toEqual(["ctrl+a shift+b"]);
    expect(taughtKeys(remapped, k(1, "scroll_down"))).toContain("e");
    expect(taughtKeys(remapped, k(1, "scroll_down"))).not.toContain("j");
    expect(taughtKeys(remapped, k(6, "new_tab"))).toEqual(["ctrl+a c"]);
    expect(taughtKeys(remapped, k(8, "workspace_picker"))).toEqual([]);
    expect(taughtKeys(linux, k(12, "edit_config"))).toEqual([]);
    expect(taughtKeys(linux, k(14, "login_fill"))).toEqual(["gl"]);
    expect(taughtKeys(linux, k(14, "downloads_picker"))).toEqual(["ctrl+b d"]);
    expect(taughtKeys(remapped, k(14, "agent_chat"))).toEqual(["ctrl+a i"]);
  });

  test("the reading lessons' commands show as the key a reader binds to them", () => {
    const own = compileKeymap({ keys: { edit_config: ["prefix+shift+e"] } });
    expect(fillTutorText(lesson(12), "{keys:edit_config}", linux)).toBe("<code>:config</code>");
    expect(fillTutorText(lesson(12), "{keys:edit_config}", own)).toBe("<kbd>ctrl+b shift+e</kbd>");
    expect(lessonText(lesson(12), own).notes.join("\n")).toMatch(
      /<kbd>ctrl\+b shift\+e<\/kbd> opens it in a tab/,
    );
  });

  test.each(KEYMAPS)("every key resolves, in every lesson (%s)", (_, keymap) => {
    for (const l of LESSONS) {
      for (const k of l.keys) {
        const shown = fillTutorText(l, `{keys:${k.action}}`, keymap) ?? "";
        expect(shown, `${l.n}: ${k.action}`).not.toBe("");
        expect(shown, `${l.n}: ${k.action}`).not.toContain("{");
        for (const key of kbds(shown)) expect(parses(key), `${l.n}: ${key}`).toBe(true);
      }
    }
  });

  test.each([
    ["linux", linux],
    ["macOS", mac],
  ] as const)("under the defaults every taught key is in force (%s)", (_, keymap) => {
    for (const l of LESSONS) {
      for (const k of l.keys) {
        const teach = (keymap.source.mac && k.mac) || k.teach;
        expect(taughtKeys(keymap, k).length, `${l.n}: ${k.action}`).toBe(teach.length);
      }
    }
  });

  test.each([
    ["linux", linux],
    ["macOS", mac],
  ] as const)("under the defaults every note and tmux line shows (%s)", (_, keymap) => {
    for (const l of LESSONS) {
      const t = lessonText(l, keymap);
      // Of lesson 7's two notes on [panes] layout, the one for the default shows.
      const layoutNotes = l.notes.filter((n) => n.includes("{if:manual}")).length;
      expect(t.notes.length, `${l.n}`).toBe(l.notes.length - layoutNotes);
      expect(t.tmux.length, `${l.n}`).toBe(l.tmux ? 2 : 0);
    }
  });

  test("an action with no key is named by its : command", () => {
    expect(fillTutorText(lesson(8), "{keys:workspace_picker}", remapped)).toBe(
      "<code>:workspace</code>",
    );
  });

  test("{prefix} is the prefix in force", () => {
    expect(fillTutorText(lesson(5), "{prefix}", linux)).toBe("<kbd>ctrl+b</kbd>");
    expect(fillTutorText(lesson(5), "{prefix}", remapped)).toBe("<kbd>ctrl+a</kbd>");
  });

  test("a line naming a default key shows only while that key is in force", () => {
    const l = lesson(6);
    expect(fillTutorText(l, "{key:new_tab:t} opens a tab", linux)).toBe("<kbd>t</kbd> opens a tab");
    expect(fillTutorText(l, "{key:new_tab:t} opens a tab", remapped)).toBeNull();
    // the prefix is part of the default: ctrl+a c is not tmux's ctrl+b c
    expect(fillTutorText(l, "{key:next_tab:prefix+n}", remapped)).toBeNull();
    const notes = lessonText(l, remapped).notes.join("\n");
    expect(notes).not.toMatch(/<kbd>t<\/kbd>/);
  });

  test("a placeholder naming an action the lesson does not declare is left for the tests", () => {
    expect(fillTutorText(lesson(1), "{keys:new_tab}", linux)).toBe("{keys:new_tab}");
  });
});

describe("the tmux lines (behaviour 26)", () => {
  test("shown with the default keys, on Linux and on macOS", () => {
    for (const n of [5, 6, 7, 8]) {
      expect(tmuxLines(lesson(n), linux), `${n}`).toHaveLength(2);
      expect(tmuxLines(lesson(n), mac), `${n}`).toHaveLength(2);
    }
    expect(tmuxLines(lesson(6), linux)[0]).toMatch(/^From tmux: <kbd>ctrl\+b c<\/kbd> new/);
  });

  test("hidden with another prefix", () => {
    for (const n of [5, 6, 7, 8]) expect(tmuxLines(lesson(n), remapped), `${n}`).toEqual([]);
  });

  test("hidden when one key it names is rebound, the prefix kept", () => {
    const own = compileKeymap({ keys: { zoom: ["prefix+m"] } });
    expect(tmuxLines(lesson(7), own)).toEqual([]);
    expect(tmuxLines(lesson(6), own)).toHaveLength(2);
  });

  test("none for lessons 1 to 4", () => {
    for (const n of [1, 2, 3, 4]) expect(tmuxLines(lesson(n), linux)).toEqual([]);
  });
});

describe("lesson 7's text follows the panes (behaviour 24, decision 25)", () => {
  const notes = (newPane?: "dwindle" | "manual") =>
    lessonText(lesson(7), linux, newPane ? { newPane } : {}).notes.join("\n");

  test("the longer side only while [panes] layout is dwindle, the default", () => {
    expect(notes()).toMatch(/along its longer side/);
    expect(notes("dwindle")).toBe(notes());
    expect(notes()).not.toMatch(/to the right/);
  });

  test('with "manual", ctrl+b enter splits right', () => {
    expect(notes("manual")).toMatch(
      /<kbd>ctrl\+b enter<\/kbd> splits the focused pane to the right/,
    );
    expect(notes("manual")).not.toMatch(/longer side/);
  });

  test("a line with {if:} shows for its layout only, in any lesson's notes", () => {
    const l = lesson(7);
    expect(fillTutorText(l, "{if:manual}x", linux)).toBeNull();
    expect(fillTutorText(l, "{if:manual}x", linux, { newPane: "manual" })).toBe("x");
    expect(fillTutorText(l, "{if:dwindle}x", linux, { newPane: "manual" })).toBeNull();
  });

  test("the key back to the tutorial and its opposite, by where the new pane went", () => {
    expect(kbds(backLine(linux, "left"))).toEqual(["ctrl+b h", "ctrl+b l"]);
    expect(kbds(backLine(linux, "up"))).toEqual(["ctrl+b k", "ctrl+b j"]);
    expect(kbds(backLine(remapped, "right"))).toEqual(["ctrl+a l", "ctrl+a h"]);
  });

  test("the practice panes close with their tabs, never with break_pane on one pane", () => {
    const close = lessonText(lesson(7), linux).steps.find((s) => s.id === "close")?.text ?? "";
    expect(kbds(close)).toEqual(["ctrl+b shift+x"]);
    expect(close).toMatch(/not here/);
    expect(kbds(strayLine(linux))).toEqual(["ctrl+b x"]);
    expect(kbds(strayLine(remapped))).toEqual(["ctrl+a x"]);
  });
});

describe("the lesson text (decision 15)", () => {
  test.each(KEYMAPS)("snapshot under the %s keymap", (_, keymap) => {
    expect(LESSONS.map((l) => ({ n: l.n, ...lessonText(l, keymap) }))).toMatchSnapshot();
  });

  test("macOS's text is Linux's but for Firefox's address bar key, cmd+l there (#2561, #2565)", () => {
    const strip = (km: Keymap) => JSON.stringify(LESSONS.map((l) => lessonText(l, km)));
    expect(strip(mac)).toBe(strip(linux).replace("<kbd>ctrl+l</kbd>", "<kbd>cmd+l</kbd>"));
    expect(kbds(lessonText(lesson(4), linux).steps[0]?.text ?? "")).toEqual(["I", "ctrl+l"]);
    expect(kbds(lessonText(lesson(4), mac).steps[0]?.text ?? "")).toEqual(["I", "cmd+l"]);
  });

  test("on macOS a taught modifier key of an action MAC_KEYS changes is its cmd key", () => {
    for (const l of LESSONS) {
      for (const k of l.keys.filter((x) => x.action in MAC_KEYS)) {
        const chords = taughtKeys(mac, k).filter((s) => !s.includes(" ") && s.includes("+"));
        for (const c of chords) expect(c, `lesson ${l.n} ${k.action}`).toMatch(/^cmd\+/);
      }
    }
  });

  test("every placeholder is filled under the defaults", () => {
    for (const l of LESSONS) {
      const t = lessonText(l, linux);
      const flat = [t.goal, ...t.steps.map((s) => s.text), ...t.notes, ...t.tmux].join("\n");
      expect(flat, `${l.n}`).not.toMatch(/\{/);
    }
  });
});

describe("the checks (decision 10, behaviour 11)", () => {
  test.each(Object.keys(WALKS).map(Number))("lesson %i is done by its result", (n) => {
    const end = run(n, WALKS[n] ?? []);
    expect(end.ticked).toEqual(lesson(n).steps.map((s) => s.id));
    expect(lessonDone(lesson(n), end)).toBe(true);
  });

  test.each(Object.keys(WALKS).map(Number))("lesson %i is not done by an empty start", (n) => {
    expect(lessonDone(lesson(n), NO_CHECK)).toBe(false);
  });

  test("a page lesson ticks nothing on another lesson's results", () => {
    for (const n of [1, 2, 3, 4, 5, 9, 10]) {
      const others = Object.entries(WALKS)
        .filter(([m]) => Number(m) !== n)
        .flatMap(([, w]) => w);
      expect(run(n, others).ticked, `${n}`).toEqual([]);
    }
  });

  test("a window lesson ticks nothing on the page lessons' results", () => {
    const page = [1, 2, 3, 4, 5, 9, 10].flatMap((m) => WALKS[m] ?? []);
    for (const n of [6, 7, 8, 11]) expect(run(n, page).ticked, `${n}`).toEqual([]);
  });

  test("lesson 1: the top alone, before the bottom, ticks nothing", () => {
    expect(run(1, [{ kind: "scroll", top: true, bottom: false }]).ticked).toEqual([]);
  });

  test("lesson 2: a link that is no practice target ticks nothing", () => {
    expect(run(2, [{ kind: "hash", hash: "#lesson-3", traversal: false }]).ticked).toEqual([]);
    expect(run(2, [{ kind: "hash", hash: "#tutor-targets", traversal: false }]).ticked).toEqual([]);
  });

  test("lesson 2: following another link after the practice link is not going back", () => {
    const obs: TutorObservation[] = [
      { kind: "hash", hash: "#tutor-target-1", traversal: false },
      { kind: "hash", hash: "#lesson-3", traversal: false },
    ];
    expect(run(2, obs).ticked).toEqual(["follow"]);
  });

  test("lesson 3: normal mode with an empty field ticks nothing", () => {
    const obs: TutorObservation[] = [
      { kind: "field", text: "  " },
      { kind: "mode", mode: "normal" },
    ];
    expect(run(3, obs).ticked).toEqual([]);
  });

  test("lesson 4: the steps in another order, and :tutor with another lesson", () => {
    const obs: TutorObservation[] = [
      { kind: "opened", lesson: 3 },
      { kind: "opened", lesson: 5 },
      { kind: "focus", on: "page" },
      { kind: "focus", on: "urlbar" },
      { kind: "focus", on: "page" },
    ];
    expect(run(4, obs).ticked).toEqual(["command", "urlbar", "page"]);
  });

  test("lesson 5: closed before a filter is not yet closed", () => {
    const obs: TutorObservation[] = [
      { kind: "keylist", open: true, filtered: false },
      { kind: "keylist", open: false, filtered: false },
    ];
    expect(run(5, obs).ticked).toEqual(["open"]);
  });

  test("lesson 6: a practice tab closed before its visit starts the lesson again", () => {
    const obs = [tabs(["tutor"]), tabs(["tutor", "new"], "new"), tabs(["tutor"])];
    const end = run(6, obs);
    expect(end.ticked).toEqual([]);
    expect(run(6, WALKS[6] ?? [], end).ticked).toEqual(["open", "leave", "visit", "close"]);
  });

  test("lesson 6: closing a tab the reader already had ticks nothing", () => {
    const obs = [tabs(["a", "tutor"]), tabs(["tutor"])];
    expect(run(6, obs).ticked).toEqual([]);
  });

  // Open question 2, answered A: Vimma's rule is left alone, a new tab opens at the end of the
  // tab line and a closed tab passes the view to its right neighbour, else its left, so the
  // check passes wherever the reader lands, with tabs on either side of the tutorial.
  test("lesson 6: done wherever the close lands, with tabs on either side of the tutorial", () => {
    const last = [
      tabs(["a", "tutor"]),
      tabs(["a", "tutor", "new"], "new"),
      tabs(["a", "tutor", "new"]),
      tabs(["a", "tutor", "new"], "new"),
      tabs(["a", "tutor"]),
    ];
    expect(lessonDone(lesson(6), run(6, last))).toBe(true);
    const first = [
      tabs(["tutor", "b"]),
      tabs(["tutor", "b", "new"], "new"),
      tabs(["tutor", "b", "new"], "b"),
      tabs(["tutor", "b", "new"]),
      tabs(["tutor", "b", "new"], "new"),
      tabs(["tutor", "b"], "b"),
    ];
    expect(lessonDone(lesson(6), run(6, first))).toBe(true);
  });

  // The tab line says a tab opened (TabOpen) before it says it is selected (TabSelect).
  test("lesson 6: a new tab seen before it is selected is still the one opened", () => {
    const obs = [
      tabs(["tutor"]),
      tabs(["tutor", "new"]),
      tabs(["tutor", "new"], "new"),
      tabs(["tutor", "new"]),
    ];
    const end = run(6, obs);
    expect(end.practice).toBe("new");
    expect(end.ticked).toEqual(["open", "leave"]);
  });

  // Lesson 7's panes: the tab a new pane shows sits beside the tutorial, which stays in view, so
  // it is no tab opened in place of the tutorial; nor is it one once that pane is gone.
  test("lesson 6: a pane's tab beside the tutorial is not the practice tab", () => {
    const split = ["tutor", "p1"];
    const obs = [
      tabs(["a", "tutor"]),
      tabs(["a", "tutor", "p1"], "p1", split),
      tabs(["a", "tutor", "p1"], "tutor", split),
      tabs(["a", "tutor", "p1"], "p1", split),
      tabs(["a", "tutor", "p1", "p2"], "p2", ["tutor", "p1", "p2"]),
      tabs(["a", "tutor", "p1", "p2"], "tutor", ["tutor", "p1", "p2"]),
      tabs(["a", "tutor", "p1"], "p1", split),
      tabs(["a", "tutor"]),
    ];
    const end = run(6, obs);
    expect(end.ticked).toEqual([]);
    expect(end.practice).toBe(null);
    expect(run(6, WALKS[6] ?? [], end).ticked).toEqual(["open", "leave", "visit", "close"]);
  });

  test("lesson 6: a pane's tab kept when its pane closed is still the reader's", () => {
    const obs = [
      tabs(["tutor"]),
      tabs(["tutor", "p1"], "p1", ["tutor", "p1"]),
      tabs(["tutor", "p1"]),
      tabs(["tutor", "p1"], "p1"),
      tabs(["tutor", "p1"]),
    ];
    expect(run(6, obs).ticked).toEqual([]);
  });

  test("lesson 6: a pane's tab never selected in its split is still the reader's", () => {
    const obs = [
      tabs(["tutor"]),
      tabs(["tutor", "p1"], "tutor", ["tutor", "p1"]),
      tabs(["tutor", "p1"]),
      tabs(["tutor", "p1"], "p1"),
    ];
    expect(run(6, obs).ticked).toEqual([]);
  });

  test("lesson 6 says where a new tab opens and which tab shows after a close", () => {
    const text = lessonText(lesson(6), linux)
      .steps.map((s) => s.text)
      .join(" ");
    expect(text).toContain("at the end of the tab line");
    expect(text).toContain("<code>:tutor 6</code>");
    expect(text).toContain("the tab to its right shows, or the one to its left");
  });

  test("lessons 6, 7 and 8 read their own observations only", () => {
    expect(run(6, WALKS[7] ?? []).ticked).toEqual([]);
    expect(run(6, WALKS[8] ?? []).ticked).toEqual([]);
    expect(run(7, WALKS[6] ?? []).ticked).toEqual([]);
    expect(run(8, WALKS[6] ?? []).ticked).toEqual([]);
  });

  test("lesson 7: zoom and layout in either order", () => {
    const [a, b, c, zoom, , layout, ...rest] = WALKS[7] ?? [];
    const swapped = [a, b, c, layout, { ...zoom, layout: "columns" }, layout, ...rest];
    const end = run(7, swapped as TutorObservation[]);
    expect(lessonDone(lesson(7), end)).toBe(true);
    expect(end.ticked).toEqual(["three", "layout", "zoom", "unzoom", "close"]);
  });

  test("lesson 7: one pane left with a practice tab behind it is not done", () => {
    const [...walk] = WALKS[7] ?? [];
    walk[walk.length - 1] = pane({ tabs: ["a", "tutor", "p2"], layout: "columns" });
    const end = run(7, walk);
    expect(end.ticked).not.toContain("close");
    expect(lessonDone(lesson(7), end)).toBe(false);
  });

  test("lesson 7: started in a split, the tabs at the start are the reader's own", () => {
    const obs = [
      pane({ tabs: ["tutor", "x"], panes: 2 }),
      pane({ tabs: ["tutor", "x", "p"], panes: 3 }),
      pane({ tabs: ["tutor", "x", "p"], panes: 3, zoomed: true }),
      pane({ tabs: ["tutor", "x", "p"], panes: 3 }),
      pane({ tabs: ["tutor", "x", "p"], panes: 3, layout: "columns" }),
      pane({ tabs: ["tutor", "x"], panes: 1, layout: "columns" }),
    ];
    expect(lessonDone(lesson(7), run(7, obs))).toBe(true);
  });

  test("lesson 7: a pane closed with its tab kept leaves a practice tab, even before three", () => {
    const obs = [
      pane({ tabs: ["a", "tutor"] }),
      pane({ tabs: ["a", "tutor", "p1"], panes: 2 }),
      pane({ tabs: ["a", "tutor", "p1"] }),
      pane({ tabs: ["a", "tutor", "p1", "p2", "p3"], panes: 3 }),
      pane({ tabs: ["a", "tutor", "p1", "p2", "p3"], panes: 3, zoomed: true }),
      pane({ tabs: ["a", "tutor", "p1", "p2", "p3"], panes: 3 }),
      pane({ tabs: ["a", "tutor", "p1", "p2", "p3"], panes: 3, layout: "columns" }),
      pane({ tabs: ["a", "tutor", "p1"], layout: "columns" }),
    ];
    expect(lessonDone(lesson(7), run(7, obs))).toBe(false);
  });

  // Open question 1, answered A: a pane left showing a tab the reader had is closed with
  // break_pane, which keeps the tab, and the lesson ends with no practice tab.
  test("lesson 7: a pane showing the reader's tab is named, and closing it finishes", () => {
    const own = ["x", "tutor"];
    const all = [...own, "p1", "p2"];
    const obs = [
      pane({ tabs: own }),
      pane({ tabs: all, shown: ["tutor", "p1", "p2"] }),
      pane({ tabs: all, shown: ["tutor", "p1", "p2"], zoomed: true }),
      pane({ tabs: all, shown: ["tutor", "p1", "p2"] }),
      pane({ tabs: all, shown: ["tutor", "p1", "p2"], layout: "tiled" }),
      pane({ tabs: ["x", "tutor", "p2"], shown: ["tutor", "x", "p2"], layout: "tiled" }),
    ];
    const mid = run(7, obs);
    expect(strayPane(mid, obs.at(-1) as TutorObservation)).toBe(true);
    expect(mid.ticked).not.toContain("close");
    const after = [
      pane({ tabs: ["x", "tutor"], shown: ["tutor", "x"], layout: "tiled" }),
      pane({ tabs: own, layout: "tiled" }),
    ];
    expect(strayPane(run(7, after.slice(0, 1), mid), after[0] as TutorObservation)).toBe(true);
    const end = run(7, after, mid);
    expect(strayPane(end, after[1] as TutorObservation)).toBe(false);
    expect(lessonDone(lesson(7), end)).toBe(true);
  });

  test("lesson 7: practice panes, the tutorial's own and one pane are never a stray pane", () => {
    const start = run(7, [pane({ tabs: ["x", "tutor"] })]);
    const split = pane({ tabs: ["x", "tutor", "p1"], shown: ["tutor", "p1"] });
    expect(strayPane(start, split)).toBe(false);
    expect(strayPane(start, pane({ tabs: ["x", "tutor"] }))).toBe(false);
    expect(strayPane(NO_CHECK, split)).toBe(false);
    expect(strayPane(start, tabs(["x"], "x"))).toBe(false);
  });

  test("lesson 7: two panes are not three", () => {
    const obs = [pane(), pane({ tabs: ["tutor", "p1"], panes: 2 })];
    expect(run(7, obs).ticked).toEqual([]);
  });

  test("lesson 8: the workspace made is remembered, whatever its name", () => {
    const obs = [
      ws({ workspaces: ["main"] }),
      ws({ workspaces: ["main", "mine"], workspace: "mine" }),
    ];
    expect(run(8, obs).practice).toBe("mine");
  });

  test("lesson 8: a workspace that appears without being entered is not the one made", () => {
    const obs = [
      ws({ workspaces: ["main"] }),
      ws({ workspaces: ["main", "agent"] }),
      ws({ workspaces: ["main", "agent", "practice"], workspace: "practice" }),
    ];
    const end = run(8, obs);
    expect(end.practice).toBe("practice");
    expect(end.ticked).toEqual(["make"]);
  });

  // Seen in a build: the window lists the new workspace before it shows it.
  test("lesson 8: a workspace listed before it is shown is still the one made", () => {
    const obs = [
      ws({ workspaces: ["main", "agent"] }),
      ws({ workspaces: ["main", "practice", "agent"] }),
      ws({ workspaces: ["main", "practice", "agent"], workspace: "practice", agent: "agent" }),
    ];
    const end = run(8, obs);
    expect(end.practice).toBe("practice");
    expect(end.ticked).toEqual(["make"]);
  });

  test("lesson 8: a workspace renamed is the reader's, by its id", () => {
    const obs = [
      ws({ workspaces: ["main", "w1"] }),
      ws({ workspaces: ["main", "w1"], workspace: "w1", name: "renamed" }),
    ];
    expect(run(8, obs).practice).toBeNull();
  });

  test("lesson 8: a workspace made away from the tutorial is the reader's", () => {
    const obs = [
      ws({ workspaces: ["main"] }),
      ws({ workspaces: ["main"], tutorial: false }),
      ws({ workspaces: ["main", "work"], workspace: "work" }),
      ws({ workspaces: ["main", "work"] }),
      ws({ workspaces: ["main", "work"], workspace: "work" }),
    ];
    const end = run(8, obs);
    expect(end.practice).toBeNull();
    expect(end.ticked).toEqual([]);
  });

  test("lesson 8: the name kept is the one the workspace made shows", () => {
    const obs = [
      ws({ workspaces: ["main"] }),
      ws({ workspaces: ["main", "w2"], workspace: "w2", name: "practice" }),
      ws({ workspaces: ["main", "w2"] }),
      ws({ workspaces: ["main", "w2"], workspace: "w2", name: "renamed" }),
    ];
    const end = run(8, obs);
    expect(end.practice).toBe("w2");
    expect(end.name).toBe("renamed");
  });

  test("lesson 8: the agent workspace is never the one made", () => {
    const obs = [
      ws({ workspaces: ["main"] }),
      ws({ workspaces: ["main", "agent"], workspace: "agent", agent: "agent" }),
    ];
    expect(run(8, obs).practice).toBeNull();
  });

  test("lesson 8: deleted before it was entered again, the lesson starts over, the picker kept", () => {
    const obs = [
      ws({ workspaces: ["main"], picker: true }),
      ws({ workspaces: ["main"] }),
      ws({ workspaces: ["main", "practice"], workspace: "practice" }),
      ws({ workspaces: ["main", "practice"] }),
      ws({ workspaces: ["main"] }),
    ];
    const end = run(8, obs);
    expect(end.ticked).toEqual(["picker"]);
    expect(end.practice).toBeNull();
  });

  test("lesson 8: deleting a workspace the reader already had ticks nothing", () => {
    const obs = [ws({ workspaces: ["main", "work"] }), ws({ workspaces: ["main"] })];
    const end = run(8, obs);
    expect(end.ticked).toEqual([]);
    expect(end.practice).toBeNull();
  });

  test("lesson 8: the picker before the workspace is made", () => {
    const walk = WALKS[8] ?? [];
    const obs = [
      ws({ workspaces: ["main", "work"], picker: true }),
      ws({ workspaces: ["main", "work"] }),
      ...walk.slice(0, 5),
      walk.at(-1) as TutorObservation,
    ];
    expect(run(8, obs).ticked).toEqual(["picker", "make", "leave", "enter", "delete"]);
  });

  test("lesson 9: a selection that is not a match ticks nothing", () => {
    const obs: TutorObservation[] = [
      { kind: "selection", match: null, empty: false },
      { kind: "selection", match: null, empty: true },
    ];
    expect(run(9, obs).ticked).toEqual([]);
  });

  test("lesson 9: going on to other matches is not yet coming back", () => {
    const obs: TutorObservation[] = [
      { kind: "selection", match: 0, empty: false },
      { kind: "selection", match: 1, empty: false },
      { kind: "selection", match: 2, empty: false },
      { kind: "selection", match: null, empty: true },
    ];
    expect(run(9, obs).ticked).toEqual(["find"]);
  });

  test("lesson 9: n round the end back to the first match comes back", () => {
    const obs: TutorObservation[] = [0, 1, 2, 3, 0].map((match) => ({
      kind: "selection",
      match,
      empty: false,
    }));
    expect(run(9, obs).ticked).toEqual(["find", "next"]);
  });

  test("lesson 9: the same match seen again in a row is no move", () => {
    const obs: TutorObservation[] = [1, 1, 1].map((match) => ({
      kind: "selection",
      match,
      empty: false,
    }));
    expect(run(9, obs).ticked).toEqual(["find"]);
  });

  test("lesson 9: nothing selected counts only after the matches were visited", () => {
    const obs: TutorObservation[] = [
      { kind: "selection", match: 0, empty: false },
      { kind: "selection", match: null, empty: true },
      { kind: "selection", match: 1, empty: false },
      { kind: "selection", match: 0, empty: false },
      { kind: "selection", match: null, empty: false },
    ];
    expect(run(9, obs).ticked).toEqual(["find", "next"]);
  });

  test("lesson 10: what the field holds, in any order and with any spacing", () => {
    const block = COPY_BLOCK.replace(/ /g, "\n  ");
    const obs: TutorObservation[] = [
      { kind: "paste", text: `x ${COPY_WORD.toUpperCase()} y` },
      { kind: "paste", text: block },
      { kind: "paste", text: "about:vimma-tutor" },
    ];
    expect(run(10, obs).ticked).toEqual(["word", "block", "url"]);
  });

  test("lesson 10: part of the paragraph, another address or a word inside a word ticks nothing", () => {
    const obs: TutorObservation[] = [
      { kind: "paste", text: COPY_BLOCK.slice(0, -5) },
      { kind: "paste", text: "about:vimma" },
      { kind: "paste", text: `${COPY_WORD}s` },
    ];
    expect(run(10, obs).ticked).toEqual([]);
  });

  test("lesson 10: lesson 3's field is not lesson 10's", () => {
    expect(run(10, [{ kind: "field", text: `about:vimma-tutor ${COPY_WORD}` }]).ticked).toEqual([]);
    expect(run(3, [{ kind: "paste", text: "hello" }]).ticked).toEqual([]);
  });

  test("lesson 11: a panel closed that was never seen open ticks nothing", () => {
    const obs: TutorObservation[] = [
      { kind: "panel", side: false, bookmarks: false },
      { kind: "panel", side: false, bookmarks: false },
    ];
    expect(run(11, obs).ticked).toEqual([]);
  });

  test("lesson 11: the bookmarks panel in any order with the side panel", () => {
    const obs: TutorObservation[] = [
      { kind: "panel", side: false, bookmarks: true },
      { kind: "panel", side: false, bookmarks: false },
      { kind: "panel", side: true, bookmarks: false },
    ];
    expect(run(11, obs).ticked).toEqual(["bookmarks", "bookmarks-close", "side"]);
  });

  test("lesson 11: the bookmarks panel opened in the side panel's place closes the side panel", () => {
    const obs: TutorObservation[] = [
      { kind: "panel", side: true, bookmarks: false },
      { kind: "panel", side: false, bookmarks: true },
    ];
    expect(run(11, obs).ticked).toEqual(["side", "side-close", "bookmarks"]);
  });

  test("lesson 11: the window's other lessons' results tick nothing, nor do its results theirs", () => {
    const others = [5, 6, 7, 8].flatMap((m) => WALKS[m] ?? []);
    expect(run(11, others).ticked).toEqual([]);
    for (const n of [5, 6, 7, 8]) expect(run(n, WALKS[11] ?? []).ticked, `${n}`).toEqual([]);
  });

  test("a done lesson stays done whatever is observed after", () => {
    const end = run(1, WALKS[1] ?? []);
    expect(run(1, [{ kind: "scroll", top: false, bottom: false }], end)).toBe(end);
  });

  test("each check is a pure function of observed state: same input, same output, no writes", () => {
    const deepFreeze = <T>(o: T): T => {
      if (o && typeof o === "object") {
        for (const v of Object.values(o)) deepFreeze(v);
        Object.freeze(o);
      }
      return o;
    };
    for (const l of LESSONS) {
      const walk = deepFreeze(structuredClone(WALKS[l.n] ?? []));
      let state = deepFreeze(structuredClone(NO_CHECK));
      for (const obs of walk) {
        const once = checkLesson(l, state, obs);
        expect(checkLesson(l, state, obs)).toEqual(once);
        state = deepFreeze(once);
      }
    }
  });
});

describe("progress (decision 13)", () => {
  test("round-trips, sorted and without duplicates", () => {
    expect(formatDone([5, 1, 2, 2])).toBe("1,2,5");
    expect(parseDone("1,2,5")).toEqual([1, 2, 5]);
    expect(parseDone(formatDone([8, 3]))).toEqual([3, 8]);
    expect(formatDone([])).toBe("");
    expect(parseDone("")).toEqual([]);
  });

  test("an unreadable value reads as nothing finished", () => {
    for (const v of ["x", "1,,2", "1, 2", "1;2", "-1", "1.5", "2,a", null, undefined, 3, [1]]) {
      expect(parseDone(v), String(v)).toEqual([]);
    }
  });

  test("a lesson this version does not have is left out, and so is a reading lesson", () => {
    expect(parseDone("0,2,15,16")).toEqual([2]);
    expect(parseDone("3,2,3")).toEqual([2, 3]);
    expect(parseDone("11,12,14")).toEqual([11]);
  });

  test("formatDone writes only lessons this version has, and never a reading lesson", () => {
    expect(formatDone([0, 2, 15, 1.5])).toBe("2");
    expect(formatDone([11, 12, 13, 14])).toBe("11");
  });

  test(":tutor opens the lesson after the highest finished one", () => {
    expect(startLesson([])).toBe(1);
    expect(startLesson([1, 2])).toBe(3);
    // a reader who skipped the Vim half is not sent back to it
    expect(startLesson([5, 6])).toBe(7);
    expect(startLesson([1, 5])).toBe(6);
    // the contents list, past the last lesson
    // the first day's lessons follow the first version's
    expect(startLesson([2, 8])).toBe(9);
    expect(startLesson([2, 10])).toBe(11);
    // past the last lesson with steps, the contents list: a reading lesson is never finished
    // (decision 29), so :tutor does not open lesson 12 for ever after
    expect(startLesson([2, 11])).toBeNull();
    expect(startLesson([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])).toBeNull();
  });

  test(":tutor N opens lesson N and refuses a number out of range, naming the range", () => {
    expect(tutorLesson("")).toEqual({ lesson: null });
    expect(tutorLesson(" 5 ")).toEqual({ lesson: 5 });
    expect(tutorLesson("11")).toEqual({ lesson: 11 });
    expect(tutorLesson("14")).toEqual({ lesson: 14 });
    for (const bad of ["0", "15", "-1", "2.5", "five", "5 6"]) {
      expect(tutorLesson(bad), bad).toEqual({
        error: `:tutor: no lesson "${bad.trim()}": the lessons are 1 to 14`,
      });
    }
  });
});

// docs/specs/startup-lazy-modules.md, decision 3: the page's module loads with the page, after
// `:tutor` opened it, so the lesson waits here, by the tab's browser, until the page takes it.
describe("the lesson :tutor asks for waits for its page", () => {
  test("a page takes the lesson asked for its tab once", () => {
    const tab = {};
    askLesson(tab, 5);
    expect(takeLesson(tab)).toBe(5);
    expect(takeLesson(tab), "a reload asks for nothing").toBeUndefined();
  });

  test("the contents list is null, and no lesson asked is undefined", () => {
    const tab = {};
    expect(takeLesson(tab)).toBeUndefined();
    askLesson(tab, null);
    expect(takeLesson(tab)).toBeNull();
  });

  test("each tab has its own, and the last ask wins", () => {
    const one = {};
    const two = {};
    askLesson(one, 2);
    askLesson(two, 7);
    askLesson(one, 3);
    expect(takeLesson(two)).toBe(7);
    expect(takeLesson(one)).toBe(3);
  });
});
