// docs/specs/hint-text-filter.md: hint sessions that filter by the targets' text and pick by
// prefix-free numbers. The core is pure and unused until the host reads `[modal] hint_filter`.
import { describe, test, expect } from "vitest";
import fc from "fast-check";
import {
  HINT_FILTER_DIGITS,
  HINT_FILTER_MAX,
  HINT_FILTER_MAX_TEXT,
  foldHintText,
  hintKey,
  hintLabels,
  hintStatus,
  isFilterKey,
  parseHintReply,
  refilterHints,
  startHints,
  visibleHints,
} from "../src/page/hints.ts";
import { parseKey } from "../src/keys/keys.mjs";

import type { HintAction, HintState } from "../src/page/hints.ts";

type T = { rect: { x: number; y: number; width: number; height: number }; text?: string };

/** One target per text, in a column, so reading order is the order given. */
const column = (texts: (string | undefined)[]): T[] =>
  texts.map((text, i) => ({
    rect: { x: 0, y: i * 20, width: 100, height: 10 },
    ...(text === undefined ? {} : { text }),
  }));

const DOCS = [
  "Guide",
  "Download",
  "Settings",
  "Getting started",
  "Settings reference",
  "Keys and modes",
  "Release notes",
  "Report a problem",
  "Search the docs",
];

const text = (texts: (string | undefined)[], action: HintAction = "hint.follow") =>
  startHints(column(texts), { action, filter: "text" });

/** Types each key of `keys` (space-separated chords), returning the last result. */
function type(state: HintState<T>, keys: string) {
  let s = state;
  let result = null;
  for (const k of keys.split(" ")) {
    ({ state: s, result } = hintKey(s, parseKey(k)));
  }
  return { state: s, result };
}

const shownTexts = (s: HintState<T>) => s.hints.map((h) => h.target.text);
const labels = (s: HintState<T>) => s.hints.map((h) => h.label);

describe("hint text filter", () => {
  test("the digits, the filter's length and a target's text have fixed bounds", () => {
    expect([HINT_FILTER_DIGITS, HINT_FILTER_MAX, HINT_FILTER_MAX_TEXT]).toEqual([
      "1234567890",
      64,
      128,
    ]);
  });

  test.each([
    [1, ["1"]],
    [10, ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"]],
    [11, ["1", "2", "3", "4", "5", "6", "7", "8", "9", "01", "02"]],
  ])("numbers are prefix-free over 1234567890: %i targets", (n, want) => {
    const s = text(Array.from({ length: n }, (_, i) => `t${i}`));
    expect(labels(s)).toEqual(want);
  });

  test("numbers are prefix-free over 1234567890: 25 and 5,000 targets", () => {
    const s25 = text(Array.from({ length: 25 }, () => "x"));
    expect(labels(s25).slice(0, 10)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "91", "92"]);
    expect(labels(s25).at(-1)).toBe("07");
    for (const n of [25, 5000]) {
      const ls = labels(text(Array.from({ length: n }, () => "")));
      expect(ls).toEqual(hintLabels(n, "1234567890"));
      expect(new Set(ls).size).toBe(n);
      const set = new Set(ls);
      for (const l of ls) {
        for (let i = 1; i < l.length; i++) expect(set.has(l.slice(0, i))).toBe(false);
      }
    }
  });

  test("a filter key keeps the targets whose text contains it and numbers them again", () => {
    const { state, result } = type(text(DOCS), "s e t");
    expect(result).toEqual({ kind: "renumber", visible: 2 });
    expect(shownTexts(state)).toEqual(["Settings", "Settings reference"]);
    expect(labels(state)).toEqual(["1", "2"]);
    expect(state.filter).toBe("set");
    expect(state.typed).toBe("");
    // Each key narrows: "r" leaves five, "re" three.
    expect(type(text(DOCS), "r").state.hints).toHaveLength(5);
    expect(type(text(DOCS), "r e").state.hints).toHaveLength(3);
  });

  test("the filter ignores case, accents and runs of white space", () => {
    expect(foldHintText("Café  Crème\tÄÖ")).toBe("cafe creme ao");
    expect(foldHintText("ﬁle")).toBe("file");
    // Compatibility characters that decompose to capitals are lower-cased too.
    expect(foldHintText("ℍello ㎒")).toBe("hello mhz");
    const s = text(["Café menu", "Cafeteria", "Other"]);
    expect(shownTexts(type(s, "c a f e").state)).toEqual(["Café menu", "Cafeteria"]);
    // An accent typed on a Nordic layout over-matches, harmlessly.
    const nordic = text(["Päivä", "Paiva", "Muu"]);
    expect(shownTexts(type(nordic, "ä").state)).toEqual(["Päivä", "Paiva"]);
    // Upper case typed with shift still filters.
    expect(shownTexts(type(s, "C A").state)).toEqual(["Café menu", "Cafeteria"]);
    // White space in the text is folded to the filter's single space.
    const spaced = text(["Read\n   more", "Reader"]);
    expect(shownTexts(type(spaced, "d space m").state)).toEqual(["Read\n   more"]);
  });

  test("a filter key that leaves one target selects it", () => {
    const { state, result } = type(text(DOCS), "r e l");
    expect(result).toEqual({
      kind: "select",
      action: "hint.follow",
      target: column(DOCS)[6],
      label: "1",
      switch: false,
      byFilter: true,
    });
    expect(state.filter).toBe("rel");
  });

  test("a session of one target waits for a key", () => {
    const s = text(["Only"]);
    expect(labels(s)).toEqual(["1"]);
    expect(hintStatus(s)).toMatchObject({ label: "1", shown: 1, all: 1 });
    expect(type(s, "1").result).toMatchObject({ kind: "select", label: "1" });
    expect(type(s, "1").result).not.toHaveProperty("byFilter");
  });

  test("a filter key that matches nothing is ignored and leaves the filter as it was", () => {
    const set = type(text(DOCS), "s e t").state;
    const { state, result } = hintKey(set, parseKey("r"));
    expect(result).toEqual({ kind: "ignored" });
    expect(state).toBe(set);
  });

  test("a digit narrows by prefix and the completing digit selects", () => {
    const s = text(Array.from({ length: 25 }, (_, i) => `link ${i}`));
    const nine = hintKey(s, parseKey("9"));
    expect(nine.result).toEqual({ kind: "narrow", visible: 10 });
    expect(visibleHints(nine.state).map((h) => h.label)).toEqual([
      "91",
      "92",
      "93",
      "94",
      "95",
      "96",
      "97",
      "98",
      "99",
      "90",
    ]);
    const pick = hintKey(nine.state, parseKey("2"));
    expect(pick.result).toMatchObject({ kind: "select", label: "92", target: s.hints[9]?.target });
    expect(pick.result).not.toHaveProperty("byFilter");
    // A digit that starts no number is ignored.
    const few = text(["a", "b", "c"]);
    expect(hintKey(few, parseKey("7")).result).toEqual({ kind: "ignored" });
  });

  test("a letter after digits drops the digits", () => {
    const s = text(Array.from({ length: 25 }, (_, i) => `link ${String.fromCharCode(97 + i)}`));
    const nine = hintKey(s, parseKey("9")).state;
    expect(nine.typed).toBe("9");
    const { state, result } = hintKey(nine, parseKey("l"));
    expect(result).toEqual({ kind: "renumber", visible: 25 });
    expect(state.typed).toBe("");
    expect(state.filter).toBe("l");
  });

  test("enter selects the first hint shown, and is ignored in label typing", () => {
    const s = type(text(DOCS), "s e t").state;
    expect(hintKey(s, parseKey("enter")).result).toMatchObject({
      kind: "select",
      label: "1",
      target: { text: "Settings" },
    });
    const many = text(Array.from({ length: 25 }, (_, i) => `x${i}`));
    const nine = hintKey(many, parseKey("9")).state;
    expect(hintKey(nine, parseKey("enter")).result).toMatchObject({ label: "91" });
    const label = startHints(column(DOCS), { action: "hint.follow" });
    expect(hintKey(label, parseKey("enter")).result).toEqual({ kind: "ignored" });
  });

  test("backspace removes a digit, then a filter character, then is ignored", () => {
    let s = type(text([...DOCS, ...Array.from({ length: 12 }, () => "settings x")]), "s").state;
    s = hintKey(s, parseKey("0")).state;
    expect([s.filter, s.typed]).toEqual(["s", "0"]);
    let r = hintKey(s, parseKey("backspace"));
    expect([r.state.filter, r.state.typed]).toEqual(["s", ""]);
    expect(r.result.kind).toBe("narrow");
    r = hintKey(r.state, parseKey("backspace"));
    expect([r.state.filter, r.state.typed]).toEqual(["", ""]);
    expect(r.result).toEqual({ kind: "renumber", visible: 21 });
    expect(labels(r.state)).toEqual(hintLabels(21, "1234567890"));
    const again = hintKey(r.state, parseKey("backspace"));
    expect(again.result).toEqual({ kind: "ignored" });
    expect(again.state).toBe(r.state);
  });

  test("esc cancels with a filter typed", () => {
    const s = type(text(DOCS), "s e").state;
    expect(hintKey(s, parseKey("esc")).result).toEqual({ kind: "cancel" });
    expect(hintKey(s, parseKey("ctrl+x")).result).toEqual({ kind: "ignored" });
    expect(hintKey(s, parseKey("tab")).result).toEqual({ kind: "ignored" });
  });

  test("a target without text matches only the empty filter", () => {
    const s = text(["Home", undefined, ""]);
    expect(labels(s)).toEqual(["1", "2", "3"]);
    const h = hintKey(s, parseKey("h"));
    expect(h.result).toMatchObject({ kind: "select", target: { text: "Home" } });
    // Back to the empty filter, the targets without text are shown again.
    const two = text(["Home", "Hub", undefined]);
    const filtered = hintKey(two, parseKey("h")).state;
    expect(filtered.hints).toHaveLength(2);
    expect(hintKey(filtered, parseKey("backspace")).state.hints).toHaveLength(3);
  });

  test("space is ignored at the start of the filter and after a space", () => {
    const s = text(["Read more", "Read  on", "Other"]);
    expect(hintKey(s, parseKey("space")).result).toEqual({ kind: "ignored" });
    const d = type(s, "r e a d space").state;
    expect(d.filter).toBe("read ");
    expect(hintKey(d, parseKey("space")).result).toEqual({ kind: "ignored" });
    // A no-break space folds to a space and follows the same rules.
    expect(hintKey(s, parseKey("\u00a0")).result).toEqual({ kind: "ignored" });
    expect(hintKey(d, parseKey("\u00a0")).result).toEqual({ kind: "ignored" });
    expect(type(d, "m").result).toMatchObject({ kind: "select", target: { text: "Read more" } });
  });

  test("the filter stops at 64 characters", () => {
    const long = "a".repeat(80);
    let s = text([long, `${long}b`]);
    for (let i = 0; i < 64; i++) s = hintKey(s, parseKey("a")).state;
    expect(s.filter).toHaveLength(64);
    const r = hintKey(s, parseKey("a"));
    expect(r.result).toEqual({ kind: "ignored" });
    expect(r.state).toBe(s);
  });

  test("follow_new_tab never switches in text filtering", () => {
    for (const keys of ["G", "g", "1", "enter"]) {
      const r = type(text(["Go", "Stay"], "hint.follow_new_tab"), keys).result;
      expect(r).toMatchObject({ kind: "select", switch: false });
    }
    const fg = type(text(["Go", "Stay"], "hint.follow_new_tab_fg"), "g").result;
    expect(fg).toMatchObject({ kind: "select", switch: true, byFilter: true });
  });

  test("label typing is unchanged by the new state fields", () => {
    const targets = column(DOCS);
    const plain = startHints(targets, { action: "hint.follow" });
    const named = startHints(targets, { action: "hint.follow", filter: "label" });
    expect(named).toEqual(plain);
    expect(Object.keys(plain).sort()).toEqual(["action", "chars", "hints", "typed"]);
    expect(hintStatus(plain)).toEqual({ action: "hint.follow", label: "a" });
    // A letter outside the labels is still ignored, and a digit too.
    expect(hintKey(plain, parseKey("x")).result).toEqual({ kind: "ignored" });
    expect(hintKey(plain, parseKey("1")).result).toEqual({ kind: "ignored" });
  });

  test("text filtering ignores hint_chars and freezes its state", () => {
    const s = startHints(column(DOCS), { action: "hint.follow", chars: "abc", filter: "text" });
    expect(s.chars).toBe("1234567890");
    expect(Object.isFrozen(s)).toBe(true);
    expect(Object.isFrozen(s.hints)).toBe(true);
    expect(Object.isFrozen(s.all)).toBe(true);
    expect(() => startHints([], { action: "hint.follow", filter: "text" })).toThrow();
  });

  test("the status names the filter, the targets shown and all of them", () => {
    const s = type(text(DOCS, "hint.follow_new_tab"), "s e t").state;
    expect(hintStatus(s)).toEqual({
      action: "hint.follow_new_tab",
      label: "1",
      text: true,
      filter: "set",
      shown: 2,
      all: 9,
    });
  });

  test("isFilterKey: one character other than a digit, or space, without ctrl, alt or meta", () => {
    for (const k of ["a", "A", "ä", "-", "space", "!", "ß"]) {
      expect(isFilterKey(parseKey(k)), k).toBe(true);
    }
    for (const k of ["1", "0", "enter", "backspace", "esc", "tab", "ctrl+a", "alt+a", "meta+a"]) {
      expect(isFilterKey(parseKey(k)), k).toBe(false);
    }
  });
});

describe("refilterHints: new targets after a wheel", () => {
  test("keeps the filter, drops the digits and numbers the new targets", () => {
    const s = type(text([...DOCS, ...Array.from({ length: 12 }, () => "set x")]), "s e t 0").state;
    expect(s.typed).toBe("0");
    const next = refilterHints(s, column(["Settings again", "Other", "Reset"]));
    expect(next.filter).toBe("set");
    expect(next.typed).toBe("");
    expect(shownTexts(next)).toEqual(["Settings again", "Reset"]);
    expect(labels(next)).toEqual(["1", "2"]);
    expect(next.all).toHaveLength(3);
  });

  test("a filter that matches one new target selects nothing until a key", () => {
    const s = type(text(DOCS), "s e t").state;
    const next = refilterHints(s, column(["Settings", "Other"]));
    expect(next.hints).toHaveLength(1);
    expect(next.filter).toBe("set");
  });

  test("a filter that matches none is cleared so that hints show", () => {
    const s = type(text(DOCS), "s e t").state;
    const next = refilterHints(s, column(["Home", "About"]));
    expect(next.filter).toBe("");
    expect(labels(next)).toEqual(["1", "2"]);
  });

  test("a label session starts again over the new targets with its characters", () => {
    const s = startHints(column(DOCS), { action: "hint.follow", chars: "sd" });
    const typed = hintKey(s, parseKey("s")).state;
    const next = refilterHints(typed, column(["a", "b"]));
    expect(next).toEqual(startHints(column(["a", "b"]), { action: "hint.follow", chars: "sd" }));
  });
});

describe("parseHintReply with filterTexts", () => {
  const rect = { x: 10, y: 20, width: 30, height: 12 };
  const one = (t: object) => ({ targets: [t], frames: [], ms: 0 });

  test("takes text on every kind, hover targets included", () => {
    for (const t of [
      { id: 0, rect, kind: "link", href: "https://example.com/", text: "Example" },
      { id: 0, rect, kind: "input", text: "Search the docs" },
      { id: 0, rect, kind: "click", text: "Save" },
      { id: 0, rect, kind: "link" },
    ]) {
      expect(parseHintReply(one(t), { filterTexts: true })?.targets).toEqual([t]);
    }
    const block = { id: 0, rect, kind: "block", blockKind: "paragraph", box: rect, text: "Para" };
    expect(parseHintReply(one(block), { blocks: true, filterTexts: true })?.targets).toEqual([
      block,
    ]);
    const hover = { id: 0, rect, kind: "hover", hoverKind: "listener", text: "Menu" };
    expect(parseHintReply(one(hover), { hover: true, filterTexts: true })?.targets).toEqual([
      hover,
    ]);
    const exact = { id: 0, rect, kind: "click", text: "x".repeat(128) };
    expect(parseHintReply(one(exact), { filterTexts: true })?.targets).toEqual([exact]);
  });

  test("refuses the whole reply for a text over 128 code units or not a string", () => {
    for (const text of ["x".repeat(129), 1, null]) {
      expect(
        parseHintReply(one({ id: 0, rect, kind: "click", text }), { filterTexts: true }),
      ).toBeNull();
      const hover = { id: 0, rect, kind: "hover", hoverKind: "link", text };
      expect(parseHintReply(one(hover), { hover: true, filterTexts: true })).toBeNull();
    }
  });

  test("a hover target without text gets no text field", () => {
    const hover = { id: 0, rect, kind: "hover", hoverKind: "listener" };
    for (const filterTexts of [false, true]) {
      expect(parseHintReply(one(hover), { hover: true, filterTexts })?.targets).toStrictEqual([
        hover,
      ]);
    }
  });

  test("without the option a hover target with text stays refused and other text is dropped", () => {
    const hover = { id: 0, rect, kind: "hover", hoverKind: "link", text: "Menu" };
    expect(parseHintReply(one(hover), { hover: true })).toBeNull();
    const click = { id: 0, rect, kind: "click", text: "Save" };
    expect(parseHintReply(one(click))?.targets).toEqual([{ id: 0, rect, kind: "click" }]);
  });
});

describe("hint text filter: edges", () => {
  test("a target's text is trimmed, so a filter's last space needs a word after it", () => {
    const s = type(text(["Go ", "Go on", "Stop"]), "g o");
    expect(shownTexts(s.state)).toEqual(["Go ", "Go on"]);
    expect(hintKey(s.state, parseKey("space")).result).toMatchObject({
      kind: "select",
      target: { text: "Go on" },
      byFilter: true,
    });
  });

  test("a text session over no targets throws no-targets", () => {
    expect(() => startHints([], { action: "hint.follow", filter: "text" })).toThrow(
      expect.objectContaining({ code: "no-targets", message: "no hint targets" }),
    );
  });

  test("backspace drops only the filter's last character", () => {
    const s = type(text(["abcd one", "abcd two", "other"]), "a b c").state;
    expect(s.filter).toBe("abc");
    const r = hintKey(s, parseKey("backspace"));
    expect(r.state.filter).toBe("ab");
    expect(r.result).toEqual({ kind: "renumber", visible: 2 });
  });

  test("enter's select is not a filter's, so no keys are swallowed after it", () => {
    const s = type(text(DOCS), "s e t").state;
    expect(hintKey(s, parseKey("enter")).result).toEqual({
      kind: "select",
      action: "hint.follow",
      target: s.hints[0]?.target,
      label: "1",
      switch: false,
    });
  });

  test("a named key is not typed into the filter, even when targets contain its name", () => {
    const s = text(["tab one", "tab two", "other"]);
    for (const k of ["tab", "f1", "pagedown"]) {
      const r = hintKey(s, parseKey(k));
      expect(r.result, k).toEqual({ kind: "ignored" });
      expect(r.state, k).toBe(s);
    }
  });
});

describe("hint text filter: properties", () => {
  const KEYS = ["a", "b", "e", "space", "1", "2", "9", "0", "enter", "backspace", "x"];
  test("numbers stay unique and prefix-free, and a select names a target containing the filter", () => {
    fc.assert(
      fc.property(
        fc.array(fc.option(fc.stringMatching(/^[ab eÉ]{0,6}$/), { nil: undefined }), {
          minLength: 1,
          maxLength: 30,
        }),
        fc.array(fc.constantFrom(...KEYS), { maxLength: 12 }),
        (texts, keys) => {
          let s = text(texts);
          for (const k of keys) {
            const { state, result } = hintKey(s, parseKey(k));
            if (result.kind === "select") {
              const target = result.target as T;
              expect(foldHintText(target.text ?? "").trim()).toContain(
                foldHintText(state.filter ?? ""),
              );
              return;
            }
            s = state;
            const ls = labels(s);
            expect(new Set(ls).size).toBe(ls.length);
            for (const a of ls) {
              for (const b of ls) if (a !== b) expect(b.startsWith(a)).toBe(false);
            }
            for (const h of s.hints) {
              expect(foldHintText(h.target.text ?? "").trim()).toContain(
                foldHintText(s.filter ?? ""),
              );
            }
          }
        },
      ),
    );
  });
});

// Sessions built by hand, as no startHints call makes them: a text session without its filter or
// its list, and labels a digit can begin without completing. Each pins a fallback that only such
// a state reaches (#1693).
describe("hint text filter: hand-built sessions (mutation-tested)", () => {
  const bare = (labels: string[], extra: Partial<HintState<T>> = {}): HintState<T> => ({
    action: "hint.follow",
    chars: HINT_FILTER_DIGITS,
    typed: "",
    hints: column(labels.map(() => undefined)).map((target, i) => ({ label: labels[i]!, target })),
    text: true,
    ...extra,
  });
  const chord = (key: string) => ({ key, ctrl: false, alt: false, shift: false, meta: false });

  test("the status of a session without a filter or a list reads an empty filter and none", () => {
    expect(hintStatus(bare([]))).toEqual({
      action: "hint.follow",
      label: null,
      text: true,
      filter: "",
      shown: 0,
      all: 0,
    });
  });

  test("backspace with no filter and no digits is ignored", () => {
    const s = bare(["1", "2"]);
    expect(hintKey(s, parseKey("backspace"))).toEqual({ state: s, result: { kind: "ignored" } });
  });

  test("a filter key over no list leaves no target", () => {
    const s = bare(["1", "2"], { filter: "a" });
    expect(hintKey(s, parseKey("b"))).toEqual({ state: s, result: { kind: "ignored" } });
  });

  test("refiltering a session without a filter keeps every target, whatever its text", () => {
    const next = refilterHints(bare([]), column(["Stryker was here!", "Other"]));
    expect(next.filter).toBe("");
    expect(shownTexts(next)).toEqual(["Stryker was here!", "Other"]);
  });

  test("a digit selects only when it completes a label", () => {
    expect(hintKey(bare(["12", "13"]), parseKey("1")).result).toEqual({
      kind: "narrow",
      visible: 2,
    });
    const one = hintKey(bare(["12"]), parseKey("1"));
    expect(one.result).toEqual({ kind: "narrow", visible: 1 });
    expect(hintKey(one.state, parseKey("2")).result).toMatchObject({
      kind: "select",
      label: "12",
    });
  });

  test("a key of several characters is no digit, even when it starts with the digits of a label", () => {
    const s = text(Array.from({ length: 20 }, (_, i) => `t${i}`));
    expect(labels(s)).toContain("90");
    expect(hintKey(s, chord("90"))).toEqual({ state: s, result: { kind: "ignored" } });
  });
});
