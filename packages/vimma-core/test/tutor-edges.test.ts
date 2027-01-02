// docs/specs/tutor.md: the edges of the lessons' checks (decision 10), of the keys the text
// names when none is in force (decision 6), of lesson 7's lines (behaviour 24, decision 25) and
// of `:tutor [N]`'s argument (behaviour 1).
import { describe, expect, test } from "vitest";
import {
  LESSONS,
  NO_CHECK,
  backLine,
  checkLesson,
  fillTutorText,
  modeKeys,
  strayLine,
  strayPane,
  tutorLesson,
} from "../src/system/tutor.ts";
import { compileKeymap } from "../src/keys/keymap.ts";

import type { Mode } from "../src/keys/modes.ts";
import type { TutorCheck, TutorLesson, TutorObservation } from "../src/system/tutor.ts";

const linux = compileKeymap();
const lesson = (n: number) => LESSONS[n - 1] as TutorLesson;

/** Runs observations through one lesson's check, keeping the state after each. */
const states = (n: number, observations: readonly TutorObservation[], from = NO_CHECK) => {
  const out: TutorCheck[] = [];
  observations.reduce((state, obs) => {
    const next = checkLesson(lesson(n), state, obs);
    out.push(next);
    return next;
  }, from);
  return out;
};
const ticked = (n: number, observations: readonly TutorObservation[]) =>
  states(n, observations).at(-1)?.ticked;

type PanesObs = Extract<TutorObservation, { kind: "panes" }>;
/** A panes observation: one pane unless `shown` names the split's tabs. */
const pane = (over: Partial<PanesObs> = {}) =>
  ({
    kind: "panes",
    tabs: ["tutor"],
    self: "tutor",
    shown: [],
    layout: "",
    zoomed: false,
    back: null,
    ...over,
  }) as const satisfies TutorObservation;

type WorkspacesObs = Extract<TutorObservation, { kind: "workspaces" }>;
/** A workspaces observation: `workspace` shown, its id as its name, the tutorial selected. */
const ws = (over: Partial<WorkspacesObs> = {}) =>
  ({
    kind: "workspaces",
    workspaces: ["main"],
    workspace: "main",
    name: over.workspace ?? "main",
    picker: false,
    agent: null,
    tutorial: true,
    ...over,
  }) as const satisfies TutorObservation;

describe("lesson 3: back to normal mode", () => {
  test("another mode after typing is not the way back", () => {
    const walk: TutorObservation[] = [
      { kind: "field", text: "hello" },
      { kind: "mode", mode: "insert" },
    ];
    expect(ticked(3, walk)).toEqual(["type"]);
  });

  test("a field with no letter after typing is not the way back", () => {
    const walk: TutorObservation[] = [
      { kind: "field", text: "hello" },
      { kind: "field", text: "123" },
    ];
    expect(ticked(3, walk)).toEqual(["type"]);
  });
});

describe("lesson 4: the address bar and the command line", () => {
  test("focus anywhere but the page after the address bar is not the page", () => {
    const walk: TutorObservation[] = [
      { kind: "focus", on: "urlbar" },
      { kind: "focus", on: "other" },
    ];
    expect(ticked(4, walk)).toEqual(["urlbar"]);
  });

  test("`:tutor` run for another lesson, or for the contents, is not the command asked for", () => {
    expect(ticked(4, [{ kind: "opened", lesson: 3 }])).toEqual([]);
    expect(ticked(4, [{ kind: "opened", lesson: null }])).toEqual([]);
  });

  test("an observation of another kind ticks nothing", () => {
    expect(ticked(4, [{ kind: "keylist", open: true, filtered: true }])).toEqual([]);
  });
});

describe("lesson 5: the key list", () => {
  test("a key list seen closed was not opened", () => {
    expect(ticked(5, [{ kind: "keylist", open: false, filtered: false }])).toEqual([]);
  });
});

describe("observations of another kind close nothing", () => {
  const field: TutorObservation = { kind: "field", text: "" };

  test("lesson 5: the key list is not closed by them", () => {
    const walk: TutorObservation[] = [{ kind: "keylist", open: true, filtered: true }, field];
    expect(ticked(5, walk)).toEqual(["open", "filter"]);
  });

  test("lesson 11: the side panel is not closed by them", () => {
    const walk: TutorObservation[] = [{ kind: "panel", side: true, bookmarks: false }, field];
    expect(ticked(11, walk)).toEqual(["side"]);
  });
});

describe("lesson 7: the panes", () => {
  const three = ["tutor", "p1", "p2"];

  test("a split first seen in a layout is not a change of layout", () => {
    const walk = [pane({ tabs: three, shown: three, layout: "columns" })];
    expect(ticked(7, walk)).toEqual(["three"]);
  });

  test("a change of layout with one pane is not the step", () => {
    const walk = [pane({ layout: "columns" }), pane({ layout: "rows" })];
    expect(ticked(7, walk)).toEqual([]);
  });

  test("zooming is not unzooming", () => {
    const walk = [pane({ tabs: three, shown: three, zoomed: true })];
    expect(ticked(7, walk)).toEqual(["three", "zoom"]);
  });

  test("leaving the split after zooming is not unzooming", () => {
    const walk = [pane({ tabs: three, shown: three, zoomed: true }), pane({ tabs: ["tutor"] })];
    expect(ticked(7, walk)).not.toContain("unzoom");
  });

  test("a tab the reader opens before the first split stays theirs", () => {
    const walk = [
      pane({ tabs: ["tutor"] }),
      pane({ tabs: ["tutor", "mine"] }),
      pane({ tabs: ["tutor", "mine", "p1", "p2"], shown: three }),
      pane({ tabs: ["tutor", "mine"] }),
    ];
    expect(ticked(7, walk)).toEqual(["three", "close"]);
  });
});

describe("lesson 8: the workspaces", () => {
  const made = [ws(), ws({ workspaces: ["main", "practice"], workspace: "practice" })];

  test("the picker seen closed is no longer open", () => {
    const [, closed] = states(8, [ws({ picker: true }), ws()]);
    expect(closed).toMatchObject({ open: false, ticked: ["picker"] });
  });

  test("the reader's workspaces are each kept once, however often they are seen", () => {
    const away = ws({ workspaces: ["main", "mine"], workspace: "main", tutorial: false });
    const end = states(8, [ws(), away, away, away]).at(-1);
    expect(end?.before).toEqual(["main", "mine"]);
  });

  test("staying in the workspace made is not leaving it", () => {
    const walk = [...made, made[1]!];
    expect(ticked(8, walk)).toEqual(["make"]);
  });

  test("the workspace made keeps its name while another is shown", () => {
    const home = ws({ workspaces: ["main", "practice"], workspace: "main", name: "Home" });
    const end = states(8, [...made.slice(0, 1), { ...made[1]!, name: "Practice" }, home]).at(-1);
    expect(end).toMatchObject({
      practice: "practice",
      name: "Practice",
      ticked: ["make", "leave"],
    });
  });

  test("after the workspace made is deleted unvisited, the tutorial's own is not taken for one made", () => {
    const end = states(8, [...made, ws(), ws()]).at(-1);
    expect(end).toMatchObject({ practice: null, ticked: [] });
  });
});

describe("strayPane: only a split of the tutorial's panes", () => {
  const state = { ...NO_CHECK, before: ["mine"] };

  test("a tabs observation is not a split", () => {
    const obs = {
      kind: "tabs",
      tabs: ["mine", "tutor"],
      selected: "tutor",
      shown: ["tutor", "mine"],
    };
    expect(strayPane(state, obs as TutorObservation)).toBe(false);
  });

  test("one tab shown is no split", () => {
    expect(strayPane(state, pane({ tabs: ["mine", "tutor"], shown: ["mine"] }))).toBe(false);
  });
});

describe("lesson 7's lines are whole sentences", () => {
  test.each(["left", "right", "up", "down"] as const)("backLine (%s)", (back) => {
    expect(backLine(linux, back)).toMatch(/\.$/);
  });

  test("strayLine", () => {
    expect(strayLine(linux)).toMatch(/\.$/);
  });
});

/** Lesson 4 with one key: `action` in `mode`, taught as nothing. */
const teaching = (action: string, mode: Mode): TutorLesson => ({
  ...lesson(4),
  keys: [{ action, mode, teach: [] }],
});

describe("an action with no key (decision 6)", () => {
  test("a command that needs an argument is not offered: the action is named", () => {
    expect(fillTutorText(teaching("open_url", "normal"), "{keys:open_url}", linux)).toBe(
      "<code>open_url</code> (no key)",
    );
  });

  test("its command is offered in normal mode only", () => {
    expect(fillTutorText(teaching("tutor", "normal"), "{keys:tutor}", linux)).toBe(
      "<code>:tutor</code>",
    );
    expect(fillTutorText(teaching("tutor", "insert"), "{keys:tutor}", linux)).toBe(
      "<code>tutor</code> (no key)",
    );
  });

  test("an action the registry does not know is named", () => {
    expect(
      fillTutorText(teaching("no_such_action", "normal"), "{keys:no_such_action}", linux),
    ).toBe("<code>no_such_action</code> (no key)");
  });
});

describe("the keys in force", () => {
  test("a key another action took in the mode is not the action's there", () => {
    const own = compileKeymap({ modal: { insert: { "<C-t>": "tab.next" } } });
    expect(modeKeys(own, "new_tab", "insert")).toEqual(["ctrl+b c"]);
  });

  test("a key bound in another mode first keeps this mode's order", () => {
    const own = compileKeymap({
      modal: {
        insert: { "<C-x>": "tab.next" },
        visual: { "<C-y>": "tab.next", "<C-x>": "tab.next" },
      },
    });
    expect(own.keysFor("next_tab").slice(-3)).toEqual([
      "ctrl+x [insert]",
      "ctrl+y [visual]",
      "ctrl+x [visual]",
    ]);
    expect(modeKeys(own, "next_tab", "visual").slice(-2)).toEqual(["ctrl+y", "ctrl+x"]);
  });

  test("a key whose own characters hold a mode's name in brackets keeps them", () => {
    const own = compileKeymap({ keys: { "tab.next": ["g [insert]x"] } });
    expect(modeKeys(own, "next_tab", "normal")).toContain("g [insert]x");
  });

  test("a normal-mode key that ends in a mode's name in brackets is no mode's tag", () => {
    const own = compileKeymap({ keys: { "tab.next": ["g [insert]"] } });
    expect(own.keysFor("next_tab")).toContain("g [insert]");
    expect(modeKeys(own, "next_tab", "normal")).toContain("g [insert]");
    expect(modeKeys(own, "next_tab", "insert")).not.toContain("g");
  });

  test("a key said to be free may be a chord, free or bound", () => {
    expect(fillTutorText(lesson(4), "{free:alt+q} is free", linux)).toBe(
      "<kbd>alt+q</kbd> is free",
    );
    expect(fillTutorText(lesson(4), "{free:ctrl+q} is free", linux)).toBeNull();
  });
});

describe(":tutor N", () => {
  test("the first lesson is a lesson", () => {
    expect(tutorLesson("1")).toEqual({ lesson: 1 });
  });

  test.each(["+3", "0x3", "3e0", "3.", "3.0"])("%s is not a lesson's number", (arg) => {
    expect(tutorLesson(arg)).toHaveProperty("error");
  });
});
