/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Copy mode's actions on the focused page (spec: docs/specs/m1-copy-mode.md): `prefix+[` enters
// it (the `visual` mode) with a caret, `v` and `V` with a selection begun; the motions move the
// caret in the focused frame, `v` starts or drops a selection, `y` copies it as plain text.
// runners.mts spreads these into CONTENT_RUNNERS; Esc is its `mode.normal`, which asks the frame
// to leave copy mode first.

import { VimmaActors } from "../actors/VimmaActors.sys.mjs";
import { linkYank } from "../core/link-urls.mjs";
import { repeatFind } from "../core/motions.mjs";

import type { Action } from "../core/dispatcher.mjs";
import type { Find, FindKind } from "../core/motions.mjs";

/** Action id → the frame's motion (actors/caret.mts). */
const MOTIONS = Object.freeze({
  "caret.left": "left",
  "caret.right": "right",
  "caret.up": "up",
  "caret.down": "down",
  "caret.word_forward": "word_forward",
  "caret.word_backward": "word_backward",
  "caret.line_start": "line_start",
  "caret.line_end": "line_end",
  "caret.top": "top",
  "caret.bottom": "bottom",
  "caret.word_end": "word_end",
  "caret.word_end_backward": "word_end_backward",
  "caret.bigword_forward": "bigword_forward",
  "caret.bigword_backward": "bigword_backward",
  "caret.bigword_end": "bigword_end",
  "caret.first_nonblank": "first_nonblank",
  "caret.paragraph_backward": "paragraph_backward",
  "caret.paragraph_forward": "paragraph_forward",
  "selection.line": "line",
  "selection.swap": "swap",
  "selection.inner_word": "inner_word",
  "selection.a_word": "a_word",
  "selection.inner_block": "inner_block",
  "selection.a_block": "a_block",
});

/** Find actions (`f x`) → their Vim kind; the frame's op is FIND_OPS[kind]. */
const FINDS: Readonly<Record<string, FindKind>> = Object.freeze({
  "caret.find_forward": "f",
  "caret.find_backward": "F",
  "caret.till_forward": "t",
  "caret.till_backward": "T",
});
const FIND_OPS: Readonly<Record<FindKind, string>> = Object.freeze({
  f: "find_forward",
  F: "find_backward",
  t: "till_forward",
  T: "till_backward",
});

/** Shown when there is no text on screen to put the caret in. */
export const NO_TEXT = "copy mode: no text on screen";
/** Shown after `y` with nothing selected. */
export const NOTHING_TO_YANK = "nothing to yank";

export function yankedText(text: string): string {
  const n = [...text].length;
  return `yanked ${n} ${n === 1 ? "char" : "chars"}`;
}

/** The last `gy` asked of each tab: a reply that comes after a newer one was asked is dropped. */
const linkTurns: WeakMap<MozBrowser, number> = new WeakMap();

/**
 * `gy` in copy mode or normal mode (docs/specs/copy-link-url.md): the URL of the link at the
 * caret or in the selection, or of the focused link, to the clipboard as plain text. Copy mode
 * ends when something was copied and stays otherwise (decision 12). A reply that comes after
 * another `gy`, or after the tab left or entered copy mode, changes nothing.
 * @param modeOf the tab's page mode now
 */
export async function yankLink(
  b: MozBrowser,
  modeOf: (browser: MozBrowser) => string | undefined,
  setMode: (browser: MozBrowser, mode: "normal" | "visual") => void,
  notify: (browser: MozBrowser, text: string) => void,
) {
  const mode = modeOf(b);
  const visual = mode === "visual";
  const turn = (linkTurns.get(b) ?? 0) + 1;
  linkTurns.set(b, turn);
  const reply = await VimmaActors.linkUrls(b, visual ? "caret" : "focus");
  if (linkTurns.get(b) !== turn || modeOf(b) !== mode) return;
  const { text, notice } = linkYank(reply);
  if (text !== null) {
    Cc["@mozilla.org/widget/clipboardhelper;1"]
      .getService(Ci.nsIClipboardHelper)
      .copyString(text, b.browsingContext?.currentWindowContext);
    if (visual) {
      setMode(b, "normal");
      VimmaActors.caret(b, "exit");
    }
  }
  notify(b, notice);
}

/**
 * The runners, given how the host sets a tab's page mode and shows a notice in its window.
 * The mode changes before the frame is asked, so the next key is already dispatched in it.
 */
export function copyModeRunners(
  setMode: (browser: MozBrowser, mode: "normal" | "visual") => void,
  notify: (browser: MozBrowser, text: string) => void,
): Record<string, (browser: MozBrowser, action: Action) => void> {
  /** Copy mode is over in the frame (no text, or it navigated): back to normal, told why. */
  const leave = (b: MozBrowser, why: string | null) => {
    setMode(b, "normal");
    if (why) notify(b, why);
  };
  /** The last f, F, t or T, for `;` and `,` (Vim's is global too). */
  let lastFind: Find | null = null;
  /** Runs a find in the focused frame. */
  const find = async (b: MozBrowser, f: Find | null, count = 1) => {
    if (!f) return;
    const op = FIND_OPS[f.kind];
    if (!(await VimmaActors.caret(b, op, count === 1 ? undefined : count, f.char))) leave(b, null);
  };
  /**
   * Enters copy mode, then runs `then` (a selection op) at the caret. Both are sent before the
   * first reply: the frame handles them in order, ahead of the motion of a key typed right
   * after (`v l l y` at once), which would otherwise move a bare caret. `then` fails only when
   * `enter` did or a later key ended copy mode, whose own runner set the mode.
   */
  const enter = async (b: MozBrowser, then: "select" | "line" | null) => {
    setMode(b, "visual");
    const entered = VimmaActors.caret(b, "enter");
    if (then) VimmaActors.caret(b, then);
    if (!(await entered)) leave(b, NO_TEXT);
  };
  const yank: (b: MozBrowser, op: "yank" | "yank_lines") => Promise<void> = async (b, op) => {
    setMode(b, "normal");
    const text = await VimmaActors.caret(b, op);
    if (typeof text !== "string" || !text) {
      notify(b, NOTHING_TO_YANK);
      return;
    }
    Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(text);
    notify(b, yankedText(text));
  };
  const runners: Record<string, (browser: MozBrowser, action: Action) => void> = {
    "mode.visual": (b) => enter(b, null),
    // Vim's v and V from normal mode (issue #2748): copy mode with a selection already begun.
    "mode.visual_select": (b) => enter(b, "select"),
    "mode.visual_line": (b) => enter(b, "line"),
    "selection.toggle": async (b) => {
      if (!(await VimmaActors.caret(b, "toggle"))) leave(b, null);
    },
    "selection.yank": (b) => yank(b, "yank"),
    "selection.yank_lines": (b) => yank(b, "yank_lines"),
    "caret.find_repeat": (b, a) => find(b, repeatFind(lastFind, false), a.count),
    "caret.find_repeat_reverse": (b, a) => find(b, repeatFind(lastFind, true), a.count),
  };
  for (const [id, kind] of Object.entries(FINDS)) {
    runners[id] = (b, a) => {
      if (typeof a.char !== "string") return;
      lastFind = { kind, char: a.char };
      return find(b, lastFind, a.count);
    };
  }
  for (const [id, op] of Object.entries(MOTIONS)) {
    runners[id] = async (b, a) => {
      if (!(await VimmaActors.caret(b, op, a.count))) leave(b, null);
    };
  }
  return runners;
}
