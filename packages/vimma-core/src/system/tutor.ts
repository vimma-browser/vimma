/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The tutorial's lessons as data (docs/specs/tutor.md decisions 6, 10 and 19): each lesson's
 * keys by action and mode, its text with placeholders filled from the keymap in force, its tmux
 * lines, and its checks as reducers over what the page and the host observe. The progress pref's
 * value is read and written here too (decision 13).
 *
 * Text placeholders, filled by fillTutorText:
 * - `{keys:<action>}`: the keys of an action the lesson teaches, in the lesson's mode for it;
 *   the taught defaults while they are in force, else every key in force, else its `:` command
 *   or its name (noKey).
 * - `{key:<action>:<binding>}`: one default key, written as defaults.ts writes it. A line that
 *   names one is shown only while that key, with the default prefix, runs the action (behaviour
 *   10): it compares the key with tmux's or Vim's, which a rebound key no longer matches.
 * - `{free:<key>}`: a key no default binds, in a line that says so; the line is shown only
 *   while normal mode leaves the key free.
 * - `{prefix}`: the prefix in force.
 * - `{if:dwindle}`, `{if:manual}`: nothing; a line that holds one is shown only while
 *   `[panes] layout` is that (behaviour 24), as lessonText's `newPane` says.
 * Markup is setup-steps' (`<kbd>`, `<code>`), so the page splits it with textParts.
 */

import { kbdList, sequenceOf } from "./setup-steps.ts";
import { COMMANDS } from "../keys/cmdline.ts";
import { getAction } from "../keys/actions.ts";
import { displayBinding, displayKey, formatKey, parseKey } from "../keys/keys.ts";
import { compileKeymap } from "../keys/keymap.ts";
import { isMode } from "../keys/modes.ts";

import type { Keymap } from "../keys/keymap.ts";
import type { Mode } from "../keys/modes.ts";
import type { Direction } from "../panes/panes.ts";

/** The page (decision 17). */
export const TUTOR_URL = "about:vimma-tutor";
/** Progress (decision 13): the finished lessons (parseDone) and whether the page was opened. */
export const DONE_PREF = "vimma.tutor.done";
export const OPENED_PREF = "vimma.tutor.opened";
/**
 * Notified by `:tutor` with the tutorial tab's browser as the subject and the lesson to show as
 * the data ("" for the contents list), so that the host, a lower layer, never imports the page.
 */
export const TUTOR_SHOW_TOPIC = "vimma-tutor-show";

/**
 * The lesson `:tutor` asked for, by the tutorial tab's browser, until that tab's page takes it.
 * It waits here, in the one module both the host and the page's module import, because the
 * page's module loads with the page, after `:tutor` opened it (docs/specs/startup-lazy-modules.md,
 * decision 3), and the page imports nothing of the host (docs/security/06-chrome-ui-rendering.md,
 * C6). Weak, so a closed tab's lesson goes with its browser.
 */
const asked: WeakMap<object, number | null> = new WeakMap();

/** `:tutor` asks the page in `browser` for `lesson` (null: the contents list). */
export function askLesson(browser: object, lesson: number | null): void {
  asked.set(browser, lesson);
}

/**
 * The lesson `:tutor` asked `browser`'s page for, forgotten once read: null for the contents list,
 * undefined when none was asked (the address was typed, or the page reloaded).
 */
export function takeLesson(browser: object): number | null | undefined {
  if (!asked.has(browser)) return undefined;
  const lesson = asked.get(browser) ?? null;
  asked.delete(browser);
  return lesson;
}

/**
 * The parts of the contents list, keyed by `TutorLesson.half`: the two halves of the first
 * version (behaviour 8), then the first day's lessons after them (behaviour 27, decision 26),
 * then the lessons to read (behaviour 28, decision 29).
 */
export const HALVES = Object.freeze({
  page: "On the page: Vim-style keys",
  window: "In the window: tmux-style keys",
  day: "Every day: find, copy, the side panel and bookmarks",
  reading: "To read: your keys, colours and where next",
});

/**
 * The guide, the page's one address out of the browser (behaviour 17): `docs/guide.md` as the
 * repository shows it, the text the tutorial's lessons are a first step into.
 */
export const GUIDE_URL = "https://github.com/vimma-browser/vimma/blob/main/docs/guide.md";

/**
 * Lesson 12's `[keys]` example, shown as a block of text: the prefix moved and a second key for
 * the side panel, as the guide's "Every key is yours" writes them. The page never writes it
 * anywhere (behaviour 12); the Vitest test loads it as a config.toml.
 */
export const KEYS_EXAMPLE =
  "[keys]\n" +
  'prefix = "ctrl+a"                           # the prefix, ctrl+b by default\n' +
  'toggle_sidebar = ["prefix+b", "<leader>n"]  # the side panel: also space n\n';

export type TutorKey = {
  action: string;
  /** the mode the lesson uses it in (decision 6) */
  mode: Mode;
  /** the defaults the lesson teaches, written as defaults.ts writes them */
  teach: readonly string[];
  /**
   * what it teaches under macOS's defaults instead, when Firefox's key there differs (MAC_KEYS):
   * a Mac reader knows `cmd+l`, not `ctrl+l`, as the address bar's key (#2561)
   */
  mac?: readonly string[];
};

export type TutorStep = { id: string; text: string };

/**
 * What the page and its host module observe (decision 10). The page reads the first six and
 * `selection` and `paste` from its own document and the tab it is in; `keylist`, `tabs`,
 * `panes`, `workspaces` and `panel` are read from the tutorial's own window, as flags, ids and
 * the names of its workspaces (decision 24).
 */
export type TutorObservation =
  /** the page is scrolled to its top; its bottom marker is in view */
  | { kind: "scroll"; top: boolean; bottom: boolean }
  /** the page's address fragment, `#` included, or "" */
  | {
      kind: "hash";
      hash: string;
      /** the fragment changed by going back or forward in the history, not by a link */
      traversal: boolean;
    }
  /** the practice field's text */
  | { kind: "field"; text: string }
  /** the tutorial tab's mode */
  | { kind: "mode"; mode: string }
  /** where the focus is in the tutorial's window */
  | { kind: "focus"; on: "page" | "urlbar" | "other" }
  /** `:tutor` selected the page, at a lesson or at the contents list (null) */
  | { kind: "opened"; lesson: number | null }
  /**
   * the key list (`ctrl+b ?`), and whether its filter holds more than spaces: not the filter's
   * text, so that what the reader types in the window's own surfaces never reaches the page
   */
  | { kind: "keylist"; open: boolean; filtered: boolean }
  /**
   * the tabs of the tutorial's workspace by an id of the host's, in the tab line's order, the
   * one selected, and the tabs of the split the tutorial is shown in, in reading order ([]
   * without one); read only while the tutorial's workspace is shown in its window (lesson 6)
   */
  | { kind: "tabs"; tabs: readonly string[]; selected: string; shown: readonly string[] }
  /**
   * lesson 7: the tabs of the tutorial's workspace as `tabs` has them, the tutorial's own id, and
   * the tabs of the split the tutorial is shown in, in reading order ([] without one); read only
   * while the tutorial's workspace is shown
   */
  | {
      kind: "panes";
      tabs: readonly string[];
      self: string;
      shown: readonly string[];
      /** the last preset the split was arranged in, "" before the first */
      layout: string;
      zoomed: boolean;
      /** the focus key's direction from the focused pane to the tutorial's, null from its own */
      back: Direction | null;
    }
  /**
   * lesson 8: the window's workspaces by the host's ids, the one shown with its name, the agent
   * workspace's id; ids, so that a workspace renamed is never taken for one made
   */
  | {
      kind: "workspaces";
      workspaces: readonly string[];
      workspace: string;
      /** the shown workspace's name, kept only for the workspace made (decision 12) */
      name: string;
      /** the agent workspace's id, which is never the one a lesson made, or null */
      agent: string | null;
      /** the workspace picker is open */
      picker: boolean;
      /** the tutorial's tab is the selected one in its window */
      tutorial: boolean;
    }
  /**
   * lesson 9: the page's own selection; `match` is which occurrence of FIND_WORD on the page,
   * counted from 0 at its top, the selection is exactly on, null when it is on anything else
   */
  | { kind: "selection"; match: number | null; empty: boolean }
  /** lesson 10's practice field's text, where the reader pastes what was copied */
  | { kind: "paste"; text: string }
  /**
   * lesson 11: which of the window's two panels in the side panel's place is open, as two flags,
   * never their rows (decision 28)
   */
  | { kind: "panel"; side: boolean; bookmarks: boolean };

/** A lesson's check state: plain data, so that the page can keep and compare it. */
export type TutorCheck = {
  /** the ids of the steps done, in the order they were ticked */
  ticked: readonly string[];
  /** the tabs (lessons 6 and 7) or workspaces (lesson 8) there were before the practice */
  before: readonly string[] | null;
  /** the practice tab's id (lesson 6) or the id of the workspace made (lesson 8) */
  practice: string | null;
  /** the name of the workspace made, as it was last shown (lesson 8) */
  name: string | null;
  /** the tutorial's tab was selected at the last observation (lesson 8) */
  from: boolean;
  /** the layout last observed (lesson 7) */
  layout: string | null;
  /** lesson 7 has seen a split, so the tabs before it are fixed */
  started: boolean;
  /** the workspace picker was seen open and not yet closed (lesson 8) */
  open: boolean;
  /** the matches the selection was on, in order, none twice in a row (lesson 9) */
  matches: readonly number[];
};

export const NO_CHECK: TutorCheck = Object.freeze({
  ticked: Object.freeze([]),
  before: null,
  practice: null,
  name: null,
  from: false,
  layout: null,
  started: false,
  open: false,
  matches: Object.freeze([]),
});

export type TutorLesson = {
  n: number;
  half: keyof typeof HALVES;
  title: string;
  /** one sentence */
  goal: string;
  keys: readonly TutorKey[];
  /** the `:` commands the text names, besides `:tutor` */
  commands: readonly string[];
  /** the practice, one tickable step each, in the order the text asks for them */
  steps: readonly TutorStep[];
  notes: readonly string[];
  /** behaviour 26: a line for a tmux user and one for everyone else, lessons 5 to 8 */
  tmux: { tmux: string; plain: string } | null;
  /** the lesson's checks: a reducer over observations (decision 10) */
  check: (state: TutorCheck, obs: TutorObservation) => TutorCheck;
};

const normal = (action: string, ...teach: string[]): TutorKey => ({
  action,
  mode: "normal",
  teach,
});
const inMode = (mode: Mode, action: string, ...teach: string[]): TutorKey => ({
  action,
  mode,
  teach,
});

/** `state` with `id` ticked; `state` itself when it already is. */
const tick = (state: TutorCheck, id: string): TutorCheck =>
  state.ticked.includes(id) ? state : { ...state, ticked: [...state.ticked, id] };
const has = (state: TutorCheck, id: string) => state.ticked.includes(id);

/** Lesson 2's practice links lead to ids that start with this, on the page itself (behaviour 19). */
export const PRACTICE_TARGET = "#tutor-target-";

function checkMove(s: TutorCheck, obs: TutorObservation): TutorCheck {
  if (obs.kind !== "scroll") return s;
  if (obs.bottom) s = tick(s, "bottom");
  return obs.top && has(s, "bottom") ? tick(s, "top") : s;
}

function checkFollow(s: TutorCheck, obs: TutorObservation): TutorCheck {
  if (obs.kind !== "hash") return s;
  if (obs.hash.startsWith(PRACTICE_TARGET)) return tick(s, "follow");
  return obs.traversal && has(s, "follow") ? tick(s, "back") : s;
}

function checkType(s: TutorCheck, obs: TutorObservation): TutorCheck {
  if (obs.kind === "field" && /\p{L}/u.test(obs.text)) return tick(s, "type");
  if (obs.kind === "mode" && obs.mode === "normal" && has(s, "type")) return tick(s, "normal");
  return s;
}

function checkGo(s: TutorCheck, obs: TutorObservation): TutorCheck {
  if (obs.kind === "focus" && obs.on === "urlbar") return tick(s, "urlbar");
  if (obs.kind === "focus" && obs.on === "page" && has(s, "urlbar")) return tick(s, "page");
  if (obs.kind === "opened" && obs.lesson === 5) return tick(s, "command");
  return s;
}

function checkKeyList(s: TutorCheck, obs: TutorObservation): TutorCheck {
  if (obs.kind !== "keylist") return s;
  if (obs.open) s = tick(s, "open");
  if (obs.open && obs.filtered) return tick(s, "filter");
  return !obs.open && has(s, "filter") ? tick(s, "close") : s;
}

/**
 * Lesson 6: the practice tab is a tab that is selected in place of the tutorial and had not been
 * seen selected or there before it, as a tab opened by `new_tab` is. A tab that appears
 * unselected is not counted as there until it is selected, since the tab line says a tab opened
 * before it says the tab is selected. A tab shown beside the tutorial, in its split, is a pane's
 * (lesson 7): the tutorial stays in view, so it is counted as the reader's and never as the
 * practice tab, selected or not. Closed before it was visited again, the lesson starts over, so that the steps
 * always follow one tab.
 */
function checkTabs(s: TutorCheck, obs: TutorObservation): TutorCheck {
  if (obs.kind !== "tabs") return s;
  const { tabs, selected, shown } = obs;
  if (s.practice === null) {
    const before = s.before;
    const beside = shown.includes(selected);
    const fresh = before !== null && !before.includes(selected) && tabs.includes(selected);
    const opened = fresh && !beside;
    const known =
      before === null ? tabs : tabs.filter((t) => before.includes(t) || shown.includes(t));
    s = { ...s, before: [...known] };
    return opened ? tick({ ...s, practice: selected }, "open") : s;
  }
  if (!tabs.includes(s.practice)) {
    return has(s, "visit") ? tick(s, "close") : { ...NO_CHECK, before: [...tabs] };
  }
  if (selected !== s.practice) return tick(s, "leave");
  return has(s, "leave") ? tick(s, "visit") : s;
}

/**
 * Lesson 7: the tabs at the first split are kept, so that the last step can tell that no
 * practice tab is left behind the one pane: the tabs of the first observation, then of each
 * one-pane observation until a split is seen. A lesson started in a split counts the tabs it
 * started with as the reader's own.
 */
function checkPanes(s: TutorCheck, obs: TutorObservation): TutorCheck {
  if (obs.kind !== "panes") return s;
  const { shown, tabs, layout, zoomed } = obs;
  const panes = Math.max(1, shown.length);
  const split = panes > 1;
  const changed = split && s.layout !== null && s.layout !== layout;
  s = { ...s, layout };
  if (s.before === null || (!split && !s.started)) s = { ...s, before: [...tabs] };
  if (split) s = { ...s, started: true };
  if (panes >= 3) s = tick(s, "three");
  if (split && zoomed) s = tick(s, "zoom");
  if (split && !zoomed && has(s, "zoom")) s = tick(s, "unzoom");
  if (changed) s = tick(s, "layout");
  const before = s.before ?? [];
  const left = !split && has(s, "three") && tabs.every((t) => before.includes(t));
  return left ? tick(s, "close") : s;
}

/**
 * Lesson 8: the workspace made is one shown straight from the tutorial, as `:wsnew` run there
 * switches to it, that the reader did not have: not there when the lesson began, nor made while
 * another tab was selected, and never the agent workspace. Only it is named for deletion
 * (decision 12). Workspaces are compared by id, so one renamed is still the reader's. The
 * window may list a new workspace before it shows it, so a workspace that appears while the
 * tutorial is selected is not yet counted as the reader's. Deleted before it was entered again,
 * the lesson starts over.
 */
function checkWorkspaces(s: TutorCheck, obs: TutorObservation): TutorCheck {
  if (obs.kind !== "workspaces") return s;
  const { workspaces, workspace, picker, tutorial } = obs;
  if (picker) s = { ...s, open: true };
  else if (s.open) s = tick({ ...s, open: false }, "picker");
  if (s.practice === null) {
    const before = s.before;
    if (before === null) return { ...s, before: [...workspaces], from: tutorial };
    const made =
      s.from &&
      !before.includes(workspace) &&
      workspaces.includes(workspace) &&
      workspace !== obs.agent;
    if (made) return tick({ ...s, practice: workspace, name: obs.name, from: tutorial }, "make");
    const theirs = tutorial
      ? before
      : [...before, ...workspaces.filter((w) => !before.includes(w))];
    return { ...s, before: theirs, from: tutorial };
  }
  if (!workspaces.includes(s.practice)) {
    if (has(s, "enter")) return tick(s, "delete");
    const keep = s.ticked.filter((id) => id === "picker");
    return { ...NO_CHECK, ticked: keep, before: [...workspaces], open: s.open, from: tutorial };
  }
  s = { ...s, from: tutorial, name: workspace === s.practice ? obs.name : s.name };
  if (workspace !== s.practice) return tick(s, "leave");
  return has(s, "leave") ? tick(s, "enter") : s;
}

/**
 * Lesson 9's practice word: on the page a few times, and nowhere else in the lesson table but
 * lesson 9's own text, which counts as a match too.
 */
export const FIND_WORD = "marmot";
/** Lesson 10's practice paragraph, copied whole with element focus. */
export const COPY_BLOCK =
  "Element focus copies a whole block of text, such as this paragraph, in one go, with no " +
  "selection to make.";
/** Lesson 10's word, copied alone with copy mode. */
export const COPY_WORD = "lantern";

/**
 * Lesson 9: a match selected is a find; the selection on another match and then on one seen
 * before is `n` and `N`, or `n` round the end of the page; nothing selected after that is a
 * search cancelled. Matches are counted on the page, so the word in the lesson's own text counts
 * too, as the find itself takes it.
 */
function checkFind(s: TutorCheck, obs: TutorObservation): TutorCheck {
  if (obs.kind !== "selection") return s;
  const { match } = obs;
  if (match === null) return obs.empty && has(s, "next") ? tick(s, "clear") : s;
  s = tick(s, "find");
  if (s.matches.at(-1) === match) return s;
  const back = s.matches.includes(match);
  s = { ...s, matches: [...s.matches, match] };
  return back ? tick(s, "next") : s;
}

/**
 * Lesson 10: what the reader pasted into the practice field, so that the page never reads the
 * clipboard (behaviour 27). The address, the paragraph and the word may be pasted in any order
 * and together; spacing is the field's, not the paragraph's.
 */
function checkCopy(s: TutorCheck, obs: TutorObservation): TutorCheck {
  if (obs.kind !== "paste") return s;
  const text = obs.text.replace(/\s+/g, " ");
  if (new RegExp(`\\b${COPY_WORD}\\b`, "i").test(text)) s = tick(s, "word");
  if (text.includes(COPY_BLOCK)) s = tick(s, "block");
  return text.includes(TUTOR_URL) ? tick(s, "url") : s;
}

/** Lessons 12 to 14 are read: no step, so nothing to tick (decision 29). */
const checkNothing = (s: TutorCheck): TutorCheck => s;

/**
 * Lesson 11: each panel seen open, then seen closed, whichever way it closed: its own key, `esc`,
 * `enter` on a row, the other panel taking its place, or a click into the page (decision 28).
 */
function checkPanel(s: TutorCheck, obs: TutorObservation): TutorCheck {
  if (obs.kind !== "panel") return s;
  if (obs.side) s = tick(s, "side");
  else if (has(s, "side")) s = tick(s, "side-close");
  if (obs.bookmarks) return tick(s, "bookmarks");
  return has(s, "bookmarks") ? tick(s, "bookmarks-close") : s;
}

/** Freezes the table to its leaves; the check functions are left as they are. */
const freeze = <T>(value: T): T => {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) freeze(v);
    Object.freeze(value);
  }
  return value;
};

/**
 * The lessons in the spec's order: the first version's (behaviours 18 to 26), then the first
 * day's (behaviour 27).
 */
export const LESSONS: readonly TutorLesson[] = freeze<TutorLesson[]>([
  {
    n: 1,
    half: "page",
    title: "Move",
    goal: "Move through a page from the keyboard.",
    keys: [
      normal("scroll_down", "j"),
      normal("scroll_up", "k"),
      normal("scroll_half_down", "d"),
      normal("scroll_half_up", "u"),
      normal("scroll_bottom", "G"),
      normal("scroll_top", "gg"),
    ],
    commands: [],
    steps: [
      {
        id: "bottom",
        text:
          "Press {keys:scroll_down} to scroll down a line and {keys:scroll_up} to scroll up; " +
          "{keys:scroll_half_down} and {keys:scroll_half_up} move half a page. Then press " +
          "{keys:scroll_bottom} to go to the bottom of this page.",
      },
      { id: "top", text: "Press {keys:scroll_top} to come back to the top." },
    ],
    notes: [
      "A count before a key repeats it: <kbd>3</kbd> and then {keys:scroll_down} scroll three " +
        "lines.",
      "For a Vim user: {key:scroll_half_down:d} and {key:scroll_half_up:u} scroll half a page " +
        "here; they do not delete or undo.",
    ],
    tmux: null,
    check: checkMove,
  },
  {
    n: 2,
    half: "page",
    title: "Follow a link",
    goal: "Follow a link without the mouse, and come back.",
    keys: [
      normal("follow_link", "f"),
      inMode("hint", "hint_cancel", "esc"),
      normal("history_back", "H"),
      normal("history_forward", "L"),
    ],
    commands: [],
    steps: [
      {
        id: "follow",
        text:
          "Press {keys:follow_link}: a label appears on every link. Type the label of a " +
          "practice link below to follow it; {keys:hint_cancel} takes the labels away.",
      },
      {
        id: "back",
        text: "Press {keys:history_back} to go back; {keys:history_forward} goes forward again.",
      },
    ],
    notes: [
      "{key:follow_link_new_tab:gF} opens a link to another web page in a new tab, so the " +
        "practice links here are for {key:follow_link:f}; {key:focus_element:F} focuses a " +
        "block of text, not a link.",
      "Hint labels are hidden from screen readers; a screen reader's own list of links reaches " +
        "the same links.",
    ],
    tmux: null,
    check: checkFollow,
  },
  {
    n: 3,
    half: "page",
    title: "Type, and get unstuck",
    goal: "Type into a field, and give the keys back to the page.",
    keys: [
      normal("focus_input", "gi"),
      normal("follow_link", "f"),
      inMode("insert", "normal_mode", "esc"),
      normal("insert_mode", "i"),
    ],
    commands: [],
    steps: [
      {
        id: "type",
        text:
          "Press {keys:focus_input} to put the cursor in the practice field, or " +
          "{keys:follow_link} and the field's label, and type a word. The status bar shows " +
          "insert mode: keys now type.",
      },
      {
        id: "normal",
        text:
          "Press {keys:normal_mode} to leave the field. The status bar shows normal mode again " +
          "and the keys act on the page; {keys:insert_mode} gives them to the page once more.",
      },
    ],
    notes: ["When keys do nothing, press {keys:normal_mode} and read the mode in the status bar."],
    tmux: null,
    check: checkType,
  },
  {
    n: 4,
    half: "page",
    title: "Go somewhere",
    goal: "Open an address or a search, and run a command.",
    keys: [
      { ...normal("focus_urlbar", "I", "ctrl+l"), mac: ["I", "meta+l"] },
      inMode("insert", "normal_mode", "esc"),
      normal("command_line", ":"),
    ],
    commands: ["open", "tabnew"],
    steps: [
      { id: "urlbar", text: "Press {keys:focus_urlbar} to put the focus in the address bar." },
      { id: "page", text: "Press {keys:normal_mode} once to give the focus back to the page." },
      {
        id: "command",
        text:
          "Press {keys:command_line}, type <code>tut</code>, press <kbd>tab</kbd> to complete " +
          "it, add <code> 5</code> and press <kbd>enter</kbd>: <code>:tutor 5</code> opens " +
          "lesson 5, the second half.",
      },
    ],
    notes: [
      "No key is bound to {free:o}: <code>:open</code> with an address or words to search " +
        "loads them in this tab, and <code>:tabnew</code> in a new one.",
    ],
    tmux: null,
    check: checkGo,
  },
  {
    n: 5,
    half: "window",
    title: "The prefix, and every other key",
    goal: "Find any key in the key list.",
    keys: [
      normal("show_keybinds", "prefix+?"),
      inMode("help", "help_filter", "/"),
      inMode("help", "help_close", "q", "esc"),
    ],
    commands: [],
    steps: [
      { id: "open", text: "Press {keys:show_keybinds}: the list of every key opens." },
      { id: "filter", text: "Press {keys:help_filter} and type <code>tab</code> to filter it." },
      { id: "close", text: "Press {keys:help_close} to close it." },
    ],
    notes: [
      "{prefix} works in every mode, in a text field and in the address bar too, and waits for " +
        "the next key with no timeout; <kbd>esc</kbd> after it cancels it.",
      "{key:find_backward:?} alone searches backwards in the page, as in Vim.",
    ],
    tmux: {
      tmux:
        "From tmux: the same prefix, with no timeout, and {key:show_keybinds:prefix+?} for the " +
        "keys. The key list filters with {key:help_filter:/}, and bare keys act too: that is " +
        "the Vim layer.",
      plain:
        "The keys after the prefix follow tmux, a program that splits a terminal into windows " +
        "and panes.",
    },
    check: checkKeyList,
  },
  {
    n: 6,
    half: "window",
    title: "Tabs, as tmux windows",
    goal: "Open a tab, move between tabs and close one.",
    keys: [
      normal("new_tab", "prefix+c"),
      normal("previous_tab", "prefix+p"),
      normal("next_tab", "prefix+n"),
      normal("select_tab_1", "prefix+1"),
      normal("select_tab_9", "prefix+9"),
      normal("close_tab", "prefix+shift+x"),
    ],
    commands: [],
    steps: [
      // Open question 2, answered A (decision 23): the steps say where Vimma's own rules lead,
      // which depends on the tabs after this one, and the checks pass wherever the reader is.
      {
        id: "open",
        text:
          "While this page is out of view, remember {keys:previous_tab}: it goes to the tab " +
          "before, which is this one while it is the last tab, and <code>:tutor 6</code> comes " +
          "back to this lesson from anywhere. Now press {keys:new_tab} to open a tab: it opens " +
          "at the end of the tab line, its address bar has the focus, and the prefix works " +
          "there.",
      },
      {
        id: "leave",
        text:
          "Press {keys:previous_tab} to leave it, and come back to this tab, with " +
          "<code>:tutor 6</code> if another tab shows.",
      },
      {
        id: "visit",
        text:
          "Go to the new tab again: {keys:next_tab} goes to the next tab. The tab line, which " +
          "shows from two tabs up, numbers the tabs: {keys:select_tab_1} to " +
          "{keys:select_tab_9} jump to one.",
      },
      {
        id: "close",
        text:
          "There, press {keys:close_tab} to close it: the tab to its right shows, or the one " +
          "to its left when it was the last, so this tab when it was right before it.",
      },
    ],
    notes: [
      "The Vim-style keys do the same: {key:new_tab:t} opens a tab, {key:next_tab:gt} and " +
        "{key:previous_tab:gT} go to the next and the previous, and {key:close_tab:x} closes " +
        "one.",
    ],
    tmux: {
      tmux:
        "From tmux: {key:new_tab:prefix+c} new, {key:next_tab:prefix+n} and " +
        "{key:previous_tab:prefix+p} next and previous, a digit to jump. Tabs count from 1 and " +
        "tmux's windows from 0; close is {key:close_tab:prefix+shift+x}, not <code>&</code>, " +
        "and rename is {key:rename_tab:prefix+shift+t}, not <code>,</code>.",
      plain: "A tab is what tmux calls a window, and the prefix keys for tabs are tmux's.",
    },
    check: checkTabs,
  },
  {
    n: 7,
    half: "window",
    title: "Panes",
    goal: "Show tabs side by side, move between them and close them again.",
    keys: [
      normal("new_pane", "prefix+enter"),
      normal("split_vertical", "prefix+v"),
      normal("split_horizontal", "prefix+minus"),
      normal("focus_pane_left", "prefix+h"),
      normal("focus_pane_down", "prefix+j"),
      normal("focus_pane_up", "prefix+k"),
      normal("focus_pane_right", "prefix+l"),
      normal("zoom", "prefix+z"),
      normal("next_layout", "prefix+space"),
      normal("close_tab", "prefix+shift+x"),
      normal("break_pane", "prefix+x"),
    ],
    commands: [],
    steps: [
      {
        id: "three",
        text:
          "Press {keys:new_pane}: a pane opens beside this one, on the start page and with the " +
          "focus, and this page names the focus key that leads back here. Come back with it, go " +
          "to the new pane again with its opposite, and there press {keys:split_vertical} or " +
          "{keys:split_horizontal} to make a third pane, to the right or below.",
      },
      { id: "zoom", text: "Come back to this pane and press {keys:zoom}: it fills the window." },
      { id: "unzoom", text: "Press {keys:zoom} again to bring the panes back." },
      {
        id: "layout",
        text:
          "Press {keys:next_layout} to move the panes into the next layout. This text may now " +
          "be narrower or lower; the key goes on through the layouts.",
      },
      {
        // Open question 1, answered A (decision 25): a practice tab closed in its pane takes the
        // pane with it, and a pane left showing one of the reader's tabs gets its own line.
        id: "close",
        text:
          "Last, close the practice panes with their tabs. Go to one with a focus key and press " +
          "{keys:close_tab} there: the tab closes, its pane with it, and the focus moves to a " +
          "pane beside it. Do the same in the other, but not here, which would close this page.",
      },
    ],
    notes: [
      "{if:dwindle}{keys:new_pane} splits the focused pane along its longer side: side by side " +
        "in a wide pane, one above the other in a tall one.",
      "{if:manual}{keys:new_pane} splits the focused pane to the right, as " +
        '<code>[panes] layout = "manual"</code> in <code>config.toml</code> sets.',
      "{keys:break_pane} takes a pane out of the split and keeps its tab open; on the last pane " +
        "it closes the tab.",
    ],
    tmux: {
      tmux:
        "From tmux: {key:zoom:prefix+z} zoom, {key:break_pane:prefix+!} break pane, " +
        "{key:next_layout:prefix+space} next layout, {key:copy_mode:prefix+[} copy mode. " +
        "{key:new_pane:prefix+enter} makes a pane with no direction to choose, which tmux has " +
        "no key for; {key:split_vertical:prefix+v} and " +
        '{key:split_horizontal:prefix+minus} stand for <code>%</code> and <code>"</code>; ' +
        "focus is {key:focus_pane_left:prefix+h} {key:focus_pane_down:prefix+j} " +
        "{key:focus_pane_up:prefix+k} {key:focus_pane_right:prefix+l}, not <code>o</code>; " +
        "and {key:break_pane:prefix+x} keeps the pane's tab.",
      plain: "A pane is a tab shown beside another, as tmux shows panes side by side.",
    },
    check: checkPanes,
  },
  {
    n: 8,
    half: "window",
    title: "Workspaces, as tmux sessions",
    goal: "Make a workspace, move between workspaces and close it again.",
    keys: [
      normal("new_workspace", "prefix+shift+n"),
      normal("last_workspace", "ctrl+^"),
      normal("next_workspace", "prefix+)"),
      normal("previous_workspace", "prefix+("),
      normal("workspace_picker", "prefix+w"),
    ],
    commands: ["wsnew", "wsdelete"],
    steps: [
      {
        id: "make",
        text:
          "Remember {keys:last_workspace}: it comes back here from the workspace you go to. " +
          "Now press {keys:new_workspace}, give the new workspace a name on the command line, " +
          "<code>practice</code> for one, and press <kbd>enter</kbd>: it opens on its start " +
          "page.",
      },
      { id: "leave", text: "Press {keys:last_workspace} to come back to this page." },
      {
        id: "enter",
        text:
          "Press {keys:next_workspace} to go to the next workspace, again until the one you made " +
          "shows, and {keys:previous_workspace} as often to come back here.",
      },
      {
        id: "picker",
        text:
          "Press {keys:workspace_picker} to list every workspace, and <kbd>esc</kbd> to close " +
          "the list.",
      },
      {
        id: "delete",
        text:
          "Type <code>:wsdelete</code> and the name of the workspace you made, press " +
          "<kbd>enter</kbd> and answer <kbd>y</kbd>. Closing a workspace deletes its " +
          "container, here an empty one.",
      },
    ],
    notes: [
      "The picker's <code>agent</code> row is the agent workspace, where AI agents work.",
      "A private window has no workspaces to practise with: try this lesson in another window.",
    ],
    tmux: {
      tmux:
        "From tmux: {key:next_workspace:prefix+)} and {key:previous_workspace:prefix+(} next " +
        "and previous, {key:workspace_picker:prefix+w} to pick one. A workspace has its own " +
        "cookies and logins; {key:last_workspace:ctrl+^} returns to the last one; new is " +
        "{key:new_workspace:prefix+shift+n}; and there is nothing to detach from: " +
        "{key:downloads_picker:prefix+d} lists downloads.",
      plain:
        "A workspace is a set of tabs with its own cookies and logins, as a tmux session is a " +
        "set of windows.",
    },
    check: checkWorkspaces,
  },
  {
    n: 9,
    half: "day",
    title: "Find",
    goal: "Find a word on the page, go from match to match, and cancel a search.",
    keys: [
      normal("find_forward", "/"),
      normal("find_next", "n"),
      normal("find_previous", "N"),
      normal("find_backward", "?"),
      normal("live_grep", "prefix+f g"),
    ],
    commands: [],
    steps: [
      {
        id: "find",
        text:
          `Press {keys:find_forward}, type <code>${FIND_WORD}</code> and press <kbd>enter</kbd>: ` +
          "the first match from the top of the view is selected, and stays selected.",
      },
      {
        id: "next",
        text:
          "Press {keys:find_next} to go to the next match and {keys:find_previous} to come back " +
          "to the one before; past the last match, they go round to the first.",
      },
      {
        id: "clear",
        text:
          "Press {keys:find_forward} again, type a few letters and press <kbd>esc</kbd>: the " +
          "search is cancelled, nothing stays selected and the page goes back to where it was.",
      },
    ],
    notes: [
      "{keys:find_backward} searches backwards, and after it {keys:find_next} goes on " +
        "backwards too.",
      "A search in lower case ignores case; one capital letter makes it match case.",
      "{keys:live_grep} searches the text of every tab in the workspace at once.",
    ],
    tmux: null,
    check: checkFind,
  },
  {
    n: 10,
    half: "day",
    title: "Copy",
    goal: "Copy the page's address, a paragraph or a single word, without the mouse.",
    keys: [
      normal("yank_url", "yy"),
      normal("follow_link", "f"),
      inMode("insert", "normal_mode", "esc"),
      normal("focus_element", "F"),
      inMode("element", "element_yank", "y"),
      normal("copy_mode_select", "v"),
      inMode("visual", "caret_down", "j"),
      inMode("visual", "caret_line_start", "0"),
      inMode("visual", "select_inner_word", "iw"),
      inMode("visual", "yank_selection", "y"),
    ],
    commands: [],
    steps: [
      // Behaviour 27: each copy is pasted into the practice field, so that the page never reads
      // the clipboard. The paste key is the system's and is not named, and the field is reached
      // with a label, since `gi` takes the first field on the page, lesson 3's (decision 27).
      {
        id: "url",
        text:
          "Press {keys:yank_url} to copy this page's address. Press {keys:follow_link} and the " +
          "label of the practice field below to put the cursor in it, paste the address there, " +
          "and press {keys:normal_mode} to give the keys back to the page.",
      },
      {
        id: "block",
        text:
          "Press {keys:focus_element}: a label appears on every block of text. Type the label " +
          "of the practice paragraph below, and press {keys:element_yank} to copy it. Paste it " +
          "into the field as before.",
      },
      {
        id: "word",
        text:
          "Press {keys:copy_mode_select}: a caret appears at the first text in view, a " +
          "selection starts there, and the status bar shows visual mode. Move it down with " +
          "{keys:caret_down} to the line below that " +
          `starts with <code>${COPY_WORD}</code>, and to the start of the line with ` +
          "{keys:caret_line_start}; press {keys:select_inner_word} to select the word and " +
          "{keys:yank_selection} to copy it. Paste it into the field.",
      },
    ],
    notes: [
      "This page never reads the clipboard: a step is done when the field holds what you copied.",
      "For a Vim user: {key:yank_url:yy} copies the page's address, not a line.",
      "After a find, {key:copy_mode_select:v} starts copy mode on the match, so " +
        "{key:yank_selection:y} copies it.",
    ],
    tmux: null,
    check: checkCopy,
  },
  {
    n: 11,
    half: "day",
    title: "The side panel and bookmarks",
    goal: "List this workspace's tabs or its bookmarks beside the page, and close the list again.",
    keys: [
      normal("toggle_sidebar", "prefix+b"),
      inMode("panel", "panel_down", "j"),
      inMode("panel", "panel_up", "k"),
      inMode("panel", "panel_open", "enter"),
      inMode("panel", "panel_close", "esc"),
      normal("toggle_bookmarks", "prefix+shift+b"),
      inMode("panel", "bookmarks_expand", "l"),
      inMode("panel", "bookmarks_collapse", "h"),
      normal("add_bookmark", "prefix+a"),
    ],
    commands: [],
    steps: [
      // Behaviour 27 and decision 28: the panels are opened and closed, and bookmarking is only
      // described, so that the lesson leaves no bookmark behind.
      {
        id: "side",
        text:
          "Press {keys:toggle_sidebar}: the side panel opens on the left with this workspace's " +
          "tabs, this one highlighted, and the status bar shows panel mode: the plain keys are " +
          "the panel's while it is open.",
      },
      {
        id: "side-close",
        text:
          "Move the highlight with {keys:panel_down} and {keys:panel_up}. Bring it back to this " +
          "tab and press {keys:panel_open}, which goes to the highlighted tab and closes the " +
          "panel, or press {keys:panel_close} to close it where you are.",
      },
      {
        id: "bookmarks",
        text:
          "Press {keys:toggle_bookmarks}: the bookmarks panel opens in the same place, with the " +
          "bookmarks of this workspace's folder, or a note when it has none yet.",
      },
      {
        id: "bookmarks-close",
        text: "Press {keys:panel_close} to close it, and the keys are the page's again.",
      },
    ],
    notes: [
      "{keys:add_bookmark} bookmarks the page you are on, from anywhere: a line at the foot of " +
        "the window offers its title in this workspace's folder, <kbd>enter</kbd> saves and " +
        "<kbd>esc</kbd> cancels. This lesson asks for no bookmark, so it leaves none behind.",
      "In the bookmarks panel, {keys:bookmarks_expand} opens a folder, or a bookmark in this " +
        "tab, and {keys:bookmarks_collapse} closes the folder.",
      "One of the two panels shows at a time. While one is open, {prefix} keys and " +
        "<code>:</code> commands still work, and a click into the page closes it, so what you " +
        "type goes where you clicked.",
    ],
    tmux: null,
    check: checkPanel,
  },
  // Behaviour 28 and decision 29: lessons to read, with no steps. They describe and ask for no
  // change: the tutorial writes no config.toml and sets no theme (behaviour 12).
  {
    n: 12,
    half: "reading",
    title: "Your keys",
    goal: "Bind any key, the prefix and the leader to your liking, in one plain file.",
    keys: [normal("edit_config"), normal("show_keybinds", "prefix+?"), normal("reload_config")],
    commands: [],
    steps: [],
    notes: [
      "Every key on this page is yours to change, the prefix {prefix} and the leader too, in " +
        "<code>~/.config/vimma/config.toml</code>. {keys:edit_config} opens it in a tab, and " +
        "writes it first with every setting commented out when it is not there yet.",
      "Under <code>[keys]</code>, an action's name takes the list of its keys. The key list, " +
        "{keys:show_keybinds}, shows each action's name beside its keys.",
      "The example below moves the prefix to <kbd>ctrl+a</kbd> and gives the side panel a " +
        "second key, <kbd>space n</kbd>, after the leader.",
      "Saving the file applies it within 2 seconds, with no restart, and {keys:reload_config} " +
        "reads it at once. This page then names your keys in place of the defaults.",
      "A mistake in the file shows in the status bar with its line, and the keys you had keep " +
        "working. This page never changes the file: what is in it is what you wrote.",
    ],
    tmux: null,
    check: checkNothing,
  },
  {
    n: 13,
    half: "reading",
    title: "Colours",
    goal: "Choose dark or light, or take your colours from Omarchy.",
    keys: [normal("theme_appearance")],
    commands: ["theme"],
    steps: [],
    notes: [
      "The status bar, the command line, the pickers, link hints, this page and Firefox's " +
        "toolbar share one theme: Vimma's own palette, dark or light as your system is, or on " +
        "Omarchy your Omarchy theme.",
      "<code>:theme dark</code> or <code>:theme light</code> keeps it dark or light whatever " +
        "the system says, and <code>:theme system</code> follows the system again, as it does " +
        "by default; {keys:theme_appearance} alone switches to the other one of the two.",
      "In <code>config.toml</code>, <code>appearance</code> under <code>[theme]</code> does " +
        "the same, and the file then wins over <code>:theme</code>. The font and its size are " +
        "there too.",
      "On Omarchy, Vimma takes its colours from your Omarchy theme and changes with it within " +
        "2 seconds; the Omarchy theme decides dark or light.",
      "This page changes no colour: a theme you set stays until you set another.",
    ],
    tmux: null,
    check: checkNothing,
  },
  {
    n: 14,
    half: "reading",
    title: "Where next",
    goal: "Know where to find the rest: the setup, what is new, logins, downloads, agents and the guide.",
    keys: [
      normal("setup"),
      normal("whats_new"),
      normal("check_updates"),
      normal("login_fill", "gl"),
      normal("downloads_picker", "prefix+d"),
      normal("mcp_command"),
      normal("agent_chat", "prefix+i"),
    ],
    commands: [],
    steps: [],
    notes: [
      "{keys:setup} runs the first-run setup again: add-ons and the search engine.",
      "{keys:whats_new} shows what changed since the version you last ran, and " +
        "{keys:check_updates} checks for a newer Vimma and says how to update it.",
      "{keys:login_fill} fills a page's login form from your password manager.",
      "{keys:downloads_picker} lists your downloads, to open, show in their folder or retry.",
      "AI agents work only in a workspace of their own, <code>agent</code>, with its own " +
        "cookies and logins; {keys:mcp_command} shows whether agents may ask to use it.",
      "{keys:agent_chat} opens Vimma's own agent beside the page, with a model you choose.",
      "<code>:tutor</code> and a lesson's number come back to any lesson here.",
    ],
    tmux: null,
    check: checkNothing,
  },
]);

/** The last lesson's number. */
const LAST = LESSONS.length;
/**
 * The lessons that can be finished: those with steps. A reading lesson is never finished, so it
 * is never stored as done (decision 29).
 */
const PRACTICE = new Set(LESSONS.filter((l) => l.steps.length > 0).map((l) => l.n));

/**
 * The keys of `action` that run it in `mode`, as the key list shows them without their mode:
 * keysFor's bindings of that mode, kept only when the mode's trie still runs the action on them
 * (a binding another one took is no longer the action's). In normal mode these are stepKeys'
 * keys, but for a key that ends in ` [` (copy_mode's `ctrl+b [`), which stepKeys takes for a
 * mode's tag: only a mode's name in brackets is read as one here.
 */
export function modeKeys(keymap: Keymap, action: string, mode: Mode): string[] {
  const live = new Set(
    keymap
      .sequences(mode)
      .filter((s) => s.name === action)
      .map((s) => s.seq),
  );
  const out: string[] = [];
  for (const shown of keymap.keysFor(action)) {
    const tag = / \[([a-z]+)\]$/.exec(shown);
    const of = tag && isMode(tag[1] ?? "") ? tag[1] : null;
    if (of !== null && of !== mode) continue;
    const key = of === null ? shown : shown.slice(0, -(tag?.[0].length ?? 0));
    if (live.has(sequenceOf(key)) && !out.includes(key)) out.push(key);
  }
  return out;
}

/** The default prefix and leader, which a `{key:}` placeholder's binding is shown with. */
let defaultChords: Pick<Keymap, "prefix" | "leader"> | null = null;
const defaults = () => (defaultChords ??= compileKeymap());

/**
 * What `{keys:<action>}` shows: the taught defaults of the keymap's platform that are in force,
 * else every key in force (the user's own), else nothing, and the caller names the action
 * (noKey).
 */
export function taughtKeys(keymap: Keymap, key: TutorKey): string[] {
  const inForce = modeKeys(keymap, key.action, key.mode);
  const teach = (keymap.source.mac && key.mac) || key.teach;
  const taught = teach.map((t) => displayBinding(t, keymap)).filter((k) => inForce.includes(k));
  return taught.length ? taught : inForce;
}

/**
 * An action with no key: its `:` command in normal mode (decision 6), as setup-v2 behaviour 17
 * names one. Outside normal mode `:` does not open the command line (it types into a field, or
 * the mode takes its own keys), and an action with no command has nothing to type, so the action
 * is named for the reader to bind under `[keys]`.
 */
function noKey(action: string, mode: Mode): string {
  const id = getAction(action)?.id;
  const cmd = COMMANDS.find((c) => c.action === id && c.argument !== "required");
  return mode === "normal" && cmd ? `<code>:${cmd.name}</code>` : `<code>${action}</code> (no key)`;
}

/** What the text says beyond the keymap: where `new_pane` splits, config `[panes] layout`. */
export type TutorOptions = { newPane?: "dwindle" | "manual" };

/**
 * `text` with its placeholders filled for `keymap`, or null when it names a default key
 * (`{key:}`) that is not in force, a key it says is free (`{free:}`) that normal mode binds, or
 * a `[panes] layout` (`{if:}`) other than `options.newPane` ("dwindle" when not given). A
 * `{keys:}` placeholder for an action the lesson does not teach is left as it is, so that the
 * lesson table's test finds it.
 */
export function fillTutorText(
  lesson: TutorLesson,
  text: string,
  keymap: Keymap,
  options: TutorOptions = {},
): string | null {
  let hidden = false;
  const filled = text.replace(
    /\{(?:keys:([a-z0-9_]+)|key:([a-z0-9_]+):([^}]+)|free:([^}]+)|if:(dwindle|manual)|prefix)\}/g,
    (all, keys?: string, one?: string, binding?: string, free?: string, when?: string) => {
      if (keys !== undefined) {
        const k = lesson.keys.find((x) => x.action === keys);
        if (!k) return all;
        const shown = taughtKeys(keymap, k);
        return shown.length ? kbdList(shown) : noKey(keys, k.mode);
      }
      if (one !== undefined && binding !== undefined) {
        const mode = lesson.keys.find((x) => x.action === one)?.mode ?? "normal";
        const { prefix, leader } = defaults();
        const shown = displayBinding(binding, { prefix, leader, mac: keymap.mac });
        if (!modeKeys(keymap, one, mode).includes(shown)) hidden = true;
        return `<kbd>${shown}</kbd>`;
      }
      if (free !== undefined) {
        if (keymap.trie("normal").children.has(formatKey(parseKey(free)))) hidden = true;
        return `<kbd>${free}</kbd>`;
      }
      if (when !== undefined) {
        if (when !== (options.newPane ?? "dwindle")) hidden = true;
        return "";
      }
      return `<kbd>${displayKey(keymap.prefix, keymap)}</kbd>`;
    },
  );
  return hidden ? null : filled;
}

/** The tmux line and the line for everyone else, or none while a key they name is not a default. */
export function tmuxLines(lesson: TutorLesson, keymap: Keymap): string[] {
  if (!lesson.tmux) return [];
  const tmux = fillTutorText(lesson, lesson.tmux.tmux, keymap);
  const plain = fillTutorText(lesson, lesson.tmux.plain, keymap);
  return tmux === null || plain === null ? [] : [tmux, plain];
}

/**
 * A lesson's text for `keymap`: notes that name a key not in force, or another `[panes] layout`
 * than `options` says, are left out.
 */
export function lessonText(
  lesson: TutorLesson,
  keymap: Keymap,
  options: TutorOptions = {},
): { goal: string; steps: TutorStep[]; notes: string[]; tmux: string[] } {
  // The goal and the steps name only {keys:} and {prefix}, which always fill (the lesson test).
  const fill = (text: string) => fillTutorText(lesson, text, keymap) ?? text;
  return {
    goal: fill(lesson.goal),
    steps: lesson.steps.map((s) => ({ id: s.id, text: fill(s.text) })),
    notes: lesson.notes.flatMap((n) => fillTutorText(lesson, n, keymap, options) ?? []),
    tmux: tmuxLines(lesson, keymap),
  };
}

const OPPOSITE: Readonly<Record<Direction, Direction>> = Object.freeze({
  left: "right",
  right: "left",
  up: "down",
  down: "up",
});

/**
 * Lesson 7's line once the page has seen where the new pane went (behaviour 24): the focus key
 * from the focused pane back to the tutorial's, and its opposite, which goes there again.
 */
export function backLine(keymap: Keymap, back: Direction): string {
  const text =
    `{keys:focus_pane_${back}} leads back here, and {keys:focus_pane_${OPPOSITE[back]}} ` +
    "goes to that pane again.";
  return fillTutorText(lesson7(), text, keymap) ?? text;
}

/**
 * Lesson 7, open question 1 (decision 25): a pane of the tutorial's split shows a tab the
 * reader had before the lesson, as when the lesson began in a split; closing that tab would
 * close the reader's own, so the page names `break_pane` for that pane (strayLine).
 */
export function strayPane(state: TutorCheck, obs: TutorObservation): boolean {
  if (obs.kind !== "panes" || state.before === null || obs.shown.length < 2) return false;
  const before = state.before;
  return obs.shown.some((t) => t !== obs.self && before.includes(t));
}

/** The line strayPane's case shows: `break_pane` for that pane, which keeps the tab. */
export function strayLine(keymap: Keymap): string {
  const text =
    "A pane shows a tab you had before this lesson. Go to it and press {keys:break_pane}: the " +
    "pane leaves the split and the tab stays open.";
  return fillTutorText(lesson7(), text, keymap) ?? text;
}

const lesson7 = () => LESSONS.find((l) => l.n === 7) as TutorLesson;

/** One observation through a lesson's checks; a lesson done stays done, its state unchanged. */
export function checkLesson(
  lesson: TutorLesson,
  state: TutorCheck,
  obs: TutorObservation,
): TutorCheck {
  return lessonDone(lesson, state) ? state : lesson.check(state, obs);
}

/** Every step of the lesson is ticked; a lesson with none, to read, is never done. */
export function lessonDone(lesson: TutorLesson, state: TutorCheck): boolean {
  return lesson.steps.length > 0 && lesson.steps.every((s) => state.ticked.includes(s.id));
}

const isLesson = (n: number) => Number.isInteger(n) && n >= 1 && n <= LAST;
/** A lesson that can be finished, and so stored in the progress pref. */
export const isPractice = (n: number) => PRACTICE.has(n);

/**
 * `vimma.tutor.done`: the finished lessons' numbers, ascending, comma-separated (`"1,2,5"`).
 * Anything else reads as nothing finished; a number this version has no lesson for is left out,
 * so a profile used by a later version with more lessons keeps working, and so is a lesson to
 * read, which is never finished.
 */
export function parseDone(text: unknown): number[] {
  if (typeof text !== "string" || !/^(?:\d+(?:,\d+)*)?$/.test(text)) return [];
  const nums = text ? text.split(",").map(Number) : [];
  return [...new Set(nums.filter(isPractice))].sort((a, b) => a - b);
}

export function formatDone(done: readonly number[]): string {
  return [...new Set(done.filter(isPractice))].sort((a, b) => a - b).join(",");
}

/**
 * Where `:tutor` opens (behaviour 1, decisions 13 and 29): the lesson after the highest
 * finished one, lesson 1 when none is, and the contents list (null) past the last lesson that
 * can be finished, since the lessons to read after it never are.
 */
export function startLesson(done: readonly number[]): number | null {
  const next = Math.max(0, ...done) + 1;
  return next > Math.max(...PRACTICE) ? null : next;
}

/**
 * `:tutor [N]`'s argument: no argument opens where startLesson says (null), a lesson's number
 * opens it, anything else is an error that names the range.
 */
export function tutorLesson(arg: string): { lesson: number | null } | { error: string } {
  const text = arg.trim();
  if (!text) return { lesson: null };
  const n = /^\d+$/.test(text) ? Number(text) : NaN;
  if (isLesson(n)) return { lesson: n };
  return { error: `:tutor: no lesson "${text}": the lessons are 1 to ${LAST}` };
}
