/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Link hints: label generation, target ordering and the hint-mode key handling.
 * See docs/specs/m1-core-logic.md § Hints.
 */

/** @import { Chord } from "../keys/keys.mjs" */
/** @import { BlockKind } from "./blocks.mjs" */
/** @import { LinkUrlsReply } from "./link-urls.mjs" */
/** @import { AgentElementInfo, AgentForm } from "../agent/agent-element.mjs" */

import { BLOCK_KINDS } from "./blocks.mjs";
import { stripInvisible } from "./pdf.mjs";
import { parseLinkUrlsReply } from "./link-urls.mjs";
import { parseAgentElement, parseAgentForms } from "../agent/agent-element.mjs";
import { clusterWidth, graphemes, textWidth } from "../text/textwidth.mjs";

/** @typedef {{ x: number, y: number, width: number, height: number }} Rect */
/** @typedef {{ rect: Rect }} Target */
/**
 * @typedef {"hint.follow" | "hint.follow_new_tab" | "hint.follow_new_tab_fg" | "hint.element"
 *   | "hint.show_target" | "hint.copy_target" | "hint.hover"} HintAction
 */
/**
 * @template {Target} [T=Target]
 * @typedef {{ label: string, target: T }} Hint
 */
/**
 * @template {Target} [T=Target]
 * @typedef {{ target: T, folded: string }} FilterEntry  a target and its text, folded
 */
/**
 * A hint session. With text filtering (docs/specs/hint-text-filter.md) it also has `text`,
 * `filter` (the characters typed, as typed), `all` (every target in reading order) and `hints`
 * holds only the targets whose text contains the filter, numbered over HINT_FILTER_DIGITS;
 * `typed` is then the digits typed. A label session has none of the extra fields.
 * @template {Target} [T=Target]
 * @typedef {{ action: HintAction, chars: string, typed: string, hints: readonly Hint<T>[],
 *   text?: true, filter?: string, all?: readonly FilterEntry<T>[] }} HintState
 */
/**
 * @template {Target} [T=Target]
 * @typedef {{ kind: "cancel" }
 *   | { kind: "ignored" }
 *   | { kind: "narrow", visible: number }
 *   | { kind: "renumber", visible: number }
 *   | { kind: "select", action: HintAction, target: T, label: string, switch: boolean,
 *       byFilter?: true }} HintResult
 *   `switch`: a new tab opened by the select is selected (docs/specs/follow-link-switch.md).
 *   `renumber`: the filter changed, so the hints shown and their numbers did.
 *   `byFilter`: a filter key left this one target (hint-text-filter behaviour 5), so the host
 *   swallows the keys that finish the word (decision 10).
 */

export class HintError extends Error {
  /**
   * @param {"bad-charset" | "bad-count" | "bad-action" | "no-targets"} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = "HintError";
    this.code = code;
  }
}

/** The home row. No `;`: Nordic and German layouts put other letters there. */
export const DEFAULT_HINT_CHARS = "asdfghjkl";

/** @type {readonly HintAction[]} */
export const HINT_ACTIONS = Object.freeze([
  "hint.follow",
  "hint.follow_new_tab",
  "hint.follow_new_tab_fg",
  "hint.element",
  "hint.show_target",
  "hint.copy_target",
  "hint.hover",
]);

/** @param {string} chars */
function checkChars(chars) {
  const list = [...chars];
  const ok =
    list.length >= 2 &&
    new Set(list).size === list.length &&
    list.every((c) => !/\s/.test(c) && c === c.toLowerCase());
  if (!ok) {
    throw new HintError(
      "bad-charset",
      `hint characters must be at least 2 distinct lowercase characters, got ${JSON.stringify(chars)}`,
    );
  }
  return list;
}

/**
 * The `n` shortest prefix-free labels over `chars`, shortest first, in charset order.
 * @param {number} n
 * @param {string} [chars]
 * @returns {string[]}
 */
export function hintLabels(n, chars = DEFAULT_HINT_CHARS) {
  const list = checkChars(chars);
  if (!Number.isInteger(n) || n < 0) {
    throw new HintError("bad-count", `hint count must be a non-negative integer, got ${n}`);
  }
  const k = list.length;
  // Stryker disable next-line EqualityOperator: at n = k the extension below gives the same k
  // labels
  if (n <= k) return list.slice(0, n);
  // base: every string of length L - 1, where k^(L-1) < n <= k^L
  let base = [""];
  // Stryker disable next-line EqualityOperator: at base.length * k = n one level deeper keeps all n
  // labels unextended
  while (base.length * k < n) base = base.flatMap((p) => list.map((c) => p + c));
  // Extending one base string loses it and gains k labels: extend the fewest, from the end.
  const s = Math.ceil((n - base.length) / (k - 1));
  const kept = base.slice(0, base.length - s);
  const extended = base.slice(base.length - s).flatMap((p) => list.map((c) => p + c));
  return [...kept, ...extended].slice(0, n);
}

/**
 * @param {Target} a
 * @param {Target} b
 */
const byPosition = (a, b) =>
  a.rect.y - b.rect.y ||
  a.rect.x - b.rect.x ||
  a.rect.height - b.rect.height ||
  a.rect.width - b.rect.width;

/**
 * Reading order: rows top to bottom, each left to right. A target joins the current row while
 * its top is above the vertical centre of the row's first target.
 * @template {Target} T
 * @param {readonly T[]} targets
 * @returns {T[]}
 */
export function orderTargets(targets) {
  const sorted = [...targets].sort(byPosition);
  /** @type {T[][]} */
  const rows = [];
  // Stryker disable next-line UnaryOperator: read only once a row exists, which sets it first
  let limit = -Infinity;
  for (const t of sorted) {
    const row = rows[rows.length - 1];
    if (row && t.rect.y < limit) {
      row.push(t);
    } else {
      rows.push([t]);
      limit = t.rect.y + t.rect.height / 2;
    }
  }
  return rows.flatMap((row) => row.sort((a, b) => a.rect.x - b.rect.x || byPosition(a, b)));
}

/** The digits text filtering numbers hints with, in number-row order (decision 4). */
export const HINT_FILTER_DIGITS = "1234567890";
/** Most characters a filter holds (the spec's "Key by key"). */
export const HINT_FILTER_MAX = 64;
/** Longest text a target carries for the filter, in code units (decision 6). */
export const HINT_FILTER_MAX_TEXT = 128;

/**
 * Text as the filter compares it (decision 7): decomposed (NFKD), lower case, with its combining
 * marks dropped, and each run of white space made one space. Lower case comes after NFKD, which
 * can make capitals ("ℍ" to "H", "㎒" to "MHz"). Not trimmed: a filter's last space is part of
 * it.
 * @param {string} s
 */
export function foldHintText(s) {
  return s.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").replace(/\s+/g, " ");
}

/**
 * Whether a key types into the filter (the spec's "Key by key"): one character other than a
 * digit, or `space`, without ctrl, alt or meta. The host uses it to keep these keys out of the
 * last keys (decision 18).
 * @param {Chord} chord
 */
export function isFilterKey(chord) {
  if (chord.ctrl || chord.alt || chord.meta) return false;
  if (chord.key === "space") return true;
  return [...chord.key].length === 1 && !/^[0-9]$/.test(chord.key);
}

/**
 * A text-filtering session over `all` with `filter`: the matching targets numbered from the
 * first digit, no digit typed.
 * @template {Target} T
 * @param {HintAction} action
 * @param {readonly FilterEntry<T>[]} all
 * @param {string} filter
 * @returns {HintState<T>}
 */
function textState(action, all, filter) {
  const needle = foldHintText(filter);
  const shown = all.filter((e) => e.folded.includes(needle));
  const labels = hintLabels(shown.length, HINT_FILTER_DIGITS);
  return Object.freeze({
    action,
    chars: HINT_FILTER_DIGITS,
    typed: "",
    hints: Object.freeze(
      shown.map((e, i) =>
        Object.freeze({ label: /** @type {string} */ (labels[i]), target: e.target }),
      ),
    ),
    text: /** @type {const} */ (true),
    filter,
    all,
  });
}

/**
 * Every target in reading order with its folded text; a target without text has "".
 * @template {Target & { text?: string }} T
 * @param {readonly T[]} targets
 * @returns {readonly FilterEntry<T>[]}
 */
const filterEntries = (targets) =>
  Object.freeze(
    orderTargets(targets).map((target) =>
      Object.freeze({ target, folded: foldHintText(target.text ?? "").trim() }),
    ),
  );

/**
 * A new hint session. `filter: "text"` (docs/specs/hint-text-filter.md) numbers the targets
 * over HINT_FILTER_DIGITS whatever `chars` is, and filters them by their `text`.
 * @template {Target & { text?: string }} T
 * @param {readonly T[]} targets
 * @param {{ action: string, chars?: string, filter?: "label" | "text" }} options
 * @returns {HintState<T>}
 */
export function startHints(targets, { action, chars = DEFAULT_HINT_CHARS, filter = "label" }) {
  if (!(/** @type {readonly string[]} */ (HINT_ACTIONS).includes(action))) {
    throw new HintError("bad-action", `not a hint action: "${action}"`);
  }
  // hint_chars is not read in text filtering (decision 4), so its labels are not built.
  if (filter === "text") {
    if (targets.length === 0) throw new HintError("no-targets", "no hint targets");
    return textState(/** @type {HintAction} */ (action), filterEntries(targets), "");
  }
  const labels = hintLabels(targets.length, chars);
  if (targets.length === 0) throw new HintError("no-targets", "no hint targets");
  const hints = orderTargets(targets).map((target, i) =>
    Object.freeze({ label: /** @type {string} */ (labels[i]), target }),
  );
  return Object.freeze({
    action: /** @type {HintAction} */ (action),
    chars,
    typed: "",
    hints: Object.freeze(hints),
  });
}

/**
 * The hints still on screen: those whose label starts with what was typed.
 * @template {Target} T
 * @param {HintState<T>} state
 * @returns {Hint<T>[]}
 */
export function visibleHints(state) {
  return state.hints.filter((h) => h.label.startsWith(state.typed));
}

/**
 * `label` with its last character upper-cased, or null when that character has no one-character
 * upper case (a digit, punctuation, ß), which no Shift on that key types
 * (docs/specs/follow-link-switch.md, open question 1 answered (a)).
 * @param {string} label
 * @returns {string | null}
 */
export function upperLast(label) {
  const chars = [...label];
  const last = chars.pop();
  if (last === undefined) return null;
  const up = last.toUpperCase();
  return [...up].length === 1 && up !== last && up.toLowerCase() === last
    ? chars.join("") + up
    : null;
}

/**
 * The case a hint session's labels are drawn in. `gF` reads the case of the last key typed (lower
 * case opens in the background, upper case goes there), so its labels are drawn lower case, the
 * background form: typing what is drawn does what `gF` is for. The other actions ignore case, and
 * their labels are drawn upper case, which reads better at the labels' small size.
 * @param {HintAction} action
 * @returns {"lower" | "upper"}
 */
export function hintLabelCase(action) {
  return action === "hint.follow_new_tab" ? "lower" : "upper";
}

/**
 * A session over new targets, after a wheel moved them (decision 13): a text session keeps its
 * filter, unless it matches none of them, and drops its digits; nothing is selected, even when
 * one target is left. A label session starts again with its characters.
 * @template {Target & { text?: string }} T
 * @param {HintState<T>} state
 * @param {readonly T[]} targets
 * @returns {HintState<T>}
 */
export function refilterHints(state, targets) {
  if (!state.text) return startHints(targets, { action: state.action, chars: state.chars });
  const next = startHints(targets, { action: state.action, filter: "text" });
  const kept = textState(
    state.action,
    /** @type {readonly FilterEntry<T>[]} */ (next.all),
    state.filter ?? "",
  );
  return kept.hints.length ? kept : next;
}

/**
 * What the status bar shows of a hint session: its action and the first label still on screen;
 * with text filtering also the filter, how many targets it leaves and how many there are.
 * @param {HintState} state  any target type: only labels are read
 * @returns {{ action: HintAction, label: string | null }
 *   | { action: HintAction, label: string | null, text: true, filter: string, shown: number,
 *       all: number }}
 */
export function hintStatus(state) {
  const label = visibleHints(state)[0]?.label ?? null;
  if (!state.text) return { action: state.action, label };
  return {
    action: state.action,
    label,
    text: true,
    filter: state.filter ?? "",
    shown: state.hints.length,
    all: state.all?.length ?? 0,
  };
}

/**
 * Whether a select opens its new tab in the foreground: always for the switching action; for
 * `gF`, when the completing key is a letter typed upper case, Caps Lock included (a letter
 * arrives lower case with shift set, keys.mjs normaliseKey). The keys before it only narrow.
 * @param {HintAction} action
 * @param {Chord} chord
 */
function switches(action, chord) {
  if (action === "hint.follow_new_tab_fg") return true;
  return action === "hint.follow_new_tab" && chord.shift && upperLast(chord.key) !== null;
}

const IGNORED = Object.freeze({ kind: /** @type {const} */ ("ignored") });
const CANCEL = Object.freeze({ kind: /** @type {const} */ ("cancel") });

/**
 * One key in hint mode.
 * @template {Target} T
 * @param {HintState<T>} state
 * @param {Chord} chord
 * @returns {{ state: HintState<T>, result: HintResult<T> }}
 */
export function hintKey(state, chord) {
  if (chord.ctrl || chord.alt || chord.meta) return { state, result: IGNORED };
  if (chord.key === "esc") return { state, result: chord.shift ? IGNORED : CANCEL };
  if (state.text) return textKey(state, chord);
  if (chord.key === "backspace") {
    if (state.typed === "") return { state, result: IGNORED };
    const next = Object.freeze({ ...state, typed: [...state.typed].slice(0, -1).join("") });
    return { state: next, result: narrow(next) };
  }
  // A letter arrives lowercase with shift set (caps lock too); other characters carry shift.
  if ([...chord.key].length !== 1 || !state.chars.includes(chord.key)) {
    return { state, result: IGNORED };
  }
  const next = Object.freeze({ ...state, typed: state.typed + chord.key });
  const visible = visibleHints(next);
  if (visible.length === 0) return { state, result: IGNORED };
  if (visible.length === 1) {
    const hit = /** @type {Hint<T>} */ (visible[0]);
    return {
      state: next,
      result: Object.freeze({
        kind: /** @type {const} */ ("select"),
        action: state.action,
        target: hit.target,
        label: hit.label,
        switch: switches(state.action, chord),
      }),
    };
  }
  return { state: next, result: narrow(next) };
}

/**
 * @param {HintState} state  any target type: only labels are read
 * @returns {{ kind: "narrow", visible: number }}
 */
const narrow = (state) => Object.freeze({ kind: "narrow", visible: visibleHints(state).length });

/**
 * @template {Target} T
 * @param {HintState<T>} state
 * @param {Hint<T>} hit
 * @param {boolean} byFilter
 * @returns {HintResult<T>}
 */
function selectHint(state, hit, byFilter) {
  // A number has no upper case and the filter ignores case: only the switching action switches
  // (decision 9).
  const result = {
    kind: /** @type {const} */ ("select"),
    action: state.action,
    target: hit.target,
    label: hit.label,
    switch: state.action === "hint.follow_new_tab_fg",
  };
  return Object.freeze(byFilter ? { ...result, byFilter: /** @type {const} */ (true) } : result);
}

/**
 * A key in a text-filtering session (the spec's "Key by key"); modifiers and Esc are handled
 * before it.
 * @template {Target} T
 * @param {HintState<T>} state
 * @param {Chord} chord
 * @returns {{ state: HintState<T>, result: HintResult<T> }}
 */
function textKey(state, chord) {
  const filter = state.filter ?? "";
  const all = state.all ?? [];
  if (chord.key === "backspace") {
    if (state.typed !== "") {
      const next = Object.freeze({ ...state, typed: state.typed.slice(0, -1) });
      return { state: next, result: narrow(next) };
    }
    if (filter === "") return { state, result: IGNORED };
    const next = textState(state.action, all, [...filter].slice(0, -1).join(""));
    return { state: next, result: renumber(next) };
  }
  if (chord.key === "enter") {
    const first = visibleHints(state)[0];
    return { state, result: first ? selectHint(state, first, false) : IGNORED };
  }
  if (/^[0-9]$/.test(chord.key)) {
    const next = Object.freeze({ ...state, typed: state.typed + chord.key });
    const visible = visibleHints(next);
    if (visible.length === 0) return { state, result: IGNORED };
    if (visible.length === 1 && visible[0]?.label === next.typed) {
      return { state: next, result: selectHint(next, /** @type {Hint<T>} */ (visible[0]), false) };
    }
    return { state: next, result: narrow(next) };
  }
  if (!isFilterKey(chord)) return { state, result: IGNORED };
  const ch = chord.key === "space" ? " " : chord.key;
  if ([...filter].length >= HINT_FILTER_MAX) return { state, result: IGNORED };
  // Any white space folds to one space, so a no-break space follows the space rules.
  const folded = foldHintText(filter);
  if (foldHintText(ch) === " " && (folded === "" || folded.endsWith(" "))) {
    return { state, result: IGNORED };
  }
  const next = textState(state.action, all, filter + ch);
  if (next.hints.length === 0) return { state, result: IGNORED };
  if (next.hints.length === 1) {
    return { state: next, result: selectHint(next, /** @type {Hint<T>} */ (next.hints[0]), true) };
  }
  return { state: next, result: renumber(next) };
}

/**
 * @param {HintState} state  any target type: only the count is read
 * @returns {{ kind: "renumber", visible: number }}
 */
const renumber = (state) => Object.freeze({ kind: "renumber", visible: state.hints.length });

/**
 * How long, in ms, chrome waits for the top frame's `Vimma:CollectHints` answer in the user's
 * hint mode: longer than a subframe's, as without it there are no hints at all.
 */
export const HINT_TOP_TIMEOUT_MS = 2000;
/**
 * An agent's collection (docs/specs/mcp-drive.md D12, mcp-forms.md F2): every frame answers
 * within this many ms of its start. No user waits on labels there, and an agent's tab is in the
 * background, whose frames' processes may be busy or just started: at the user's 150 ms, a
 * frame of another site would be left out of the list without a word. The calls give up after
 * 5 s, so the frames that answered are still listed then.
 */
export const HINT_AGENT_FRAMES_MS = 4000;
/**
 * How long, in ms, a top frame waits for its first viewport size before it collects (the
 * content actor's `#sized`): under HINT_TOP_TIMEOUT_MS, and so under HINT_AGENT_FRAMES_MS, so
 * that its answer still counts.
 */
export const HINT_SIZE_WAIT_MS = 1500;

/** Most targets one frame may report (`Vimma:CollectHints`, docs/specs/m1-hints.md). */
export const HINT_REPLY_MAX_TARGETS = 5000;
/** Most subframes one frame may report. */
export const HINT_REPLY_MAX_FRAMES = 64;
/** Longest href a link target may carry (for `gF`). */
export const HINT_REPLY_MAX_HREF = 8192;
/** Longest link text a target may carry (an agent's `f`, docs/specs/mcp-drive.md D12). */
export const HINT_REPLY_MAX_TEXT = 512;
/** Coordinates beyond this are not on any screen. */
const MAX_COORD = 1e6;
/** @type {ReadonlySet<string>} */
const TARGET_KINDS = new Set(["link", "input", "click", "block", "hover"]);
/** @type {ReadonlySet<string>} */
const BLOCK_KIND_SET = new Set(BLOCK_KINDS);

/** @typedef {"link" | "input" | "click" | "block" | "hover"} TargetKind */
/**
 * What made an element a hover target (docs/specs/hover.md decision 4): one of `f`'s kinds, a
 * hover listener or attribute, or a text block.
 * @typedef {"link" | "click" | "input" | "listener" | "block"} HoverKind
 */
/** @type {readonly HoverKind[]} */
export const HOVER_KINDS = Object.freeze(["link", "click", "input", "listener", "block"]);
/** @type {ReadonlySet<string>} */
const HOVER_KIND_SET = new Set(HOVER_KINDS);
/** The kinds that yield to a hover target inside them ("innermost wins", decision 4). */
const YIELDING = new Set(["listener", "block"]);

/**
 * Which hover candidates get a label (docs/specs/hover.md decision 4, "innermost wins"): a text
 * block or a listener element that holds another candidate gets none, so a paragraph with a link
 * is labelled on the link alone; `f`'s own targets (links, buttons, fields) keep theirs, as `f`
 * labels them. Each candidate names the nearest candidate around it by index (-1: none).
 * @param {readonly { kind: HoverKind, parent: number }[]} candidates
 * @returns {boolean[]} whether each keeps its label
 */
export function innermostHover(candidates) {
  // Stryker disable next-line ArrowFunction: undefined and false both read as not held
  const holds = candidates.map(() => false);
  candidates.forEach((c, i) => {
    // Every candidate around this one holds it; a loop in what a child sent stops at a repeat.
    const seen = new Set([i]);
    for (let p = c.parent; Number.isInteger(p) && p >= 0 && p < candidates.length;) {
      if (seen.has(p)) break;
      seen.add(p);
      holds[p] = true;
      p = /** @type {{ parent: number }} */ (candidates[p]).parent;
    }
  });
  return candidates.map((c, i) => !(YIELDING.has(c.kind) && holds[i]));
}

/** The widest the status bar shows a hovered element's text (decision 8), in columns. */
export const HOVER_TEXT_COLUMNS = 40;

/**
 * A hovered element's text as the status bar shows it (decision 8): untrusted page text, with
 * runs of white space made one space and control and format characters dropped, so no markup
 * and nothing that reorders the bar reaches it; cut at HOVER_TEXT_COLUMNS with an ellipsis.
 * @param {string} text
 */
export function hoverStatusText(text) {
  const flat = stripInvisible(text.replace(/\s+/g, " ")).trim();
  if (textWidth(flat) <= HOVER_TEXT_COLUMNS) return flat;
  let out = "";
  let used = 0;
  for (const { segment } of graphemes(flat)) {
    const w = clusterWidth(segment);
    if (used + w > HOVER_TEXT_COLUMNS - 1) break;
    out += segment;
    used += w;
  }
  return `${out}…`;
}

/** Longest text a hover reply may carry, before hoverStatusText cuts it. */
export const HOVER_REPLY_MAX_TEXT = 4096;

/**
 * A `Vimma:Hover` reply (docs/specs/hover.md) from a content process, which may be compromised:
 * whether the element is hovered now, and its text for the status bar, cleaned and cut
 * (hoverStatusText); null for anything malformed. Never throws.
 * @param {unknown} value
 * @returns {{ hovered: boolean, text: string } | null}
 */
export function parseHoverReply(value) {
  try {
    // Stryker disable next-line ConditionalExpression,LogicalOperator: a number or an array has no
    // boolean hovered, and destructuring null throws into the catch: null either way
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const { hovered, text } = /** @type {Record<string, unknown>} */ (value);
    if (typeof hovered !== "boolean") return null;
    if (!hovered) return { hovered, text: "" };
    if (typeof text !== "string" || text.length > HOVER_REPLY_MAX_TEXT) return null;
    return { hovered, text: hoverStatusText(text) };
  } /* Stryker disable next-line BlockStatement: nothing in the try throws after the checks */ catch {
    return null;
  }
}
/**
 * `rect` is where the label goes (for a text block, its first visible line); a block also
 * carries its kind and its whole border box, for the outline (docs/specs/element-focus.md). An
 * agent's collection (docs/specs/mcp-drive.md D12) is of links only, each with its text; an
 * agent's `vimma_elements` (docs/specs/mcp-forms.md F5) is of every kind but blocks, each with the
 * child's description of it (`agent`), and the frame's forms.
 * A hover collection's targets (docs/specs/hover.md) are all of kind `hover`, each with what made
 * it one (`hoverKind`), and carry nothing else.
 * @typedef {{ id: number, rect: Rect, kind: TargetKind, href?: string, text?: string, blockKind?: BlockKind, box?: Rect, agent?: AgentElementInfo, hoverKind?: HoverKind }} ReplyTarget
 */
/** @typedef {{ id: number, rect: Rect }} ReplyFrame */
/** @typedef {{ targets: ReplyTarget[], frames: ReplyFrame[], ms: number, forms?: AgentForm[] }} HintReply */

/** @param {unknown} n */
const isIndex = (n) => Number.isSafeInteger(n) && /** @type {number} */ (n) >= 0;

/** @param {unknown} n */
// Stryker disable next-line LogicalOperator: Number.isFinite is false for anything but a number,
// and Infinity fails the bound
const isCoord = (n) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) < MAX_COORD;

/**
 * @param {unknown} value
 * @returns {Rect | null}
 */
function parseRect(value) {
  if (typeof value !== "object" || value === null) return null;
  const { x, y, width, height } = /** @type {Record<string, unknown>} */ (value);
  if (!isCoord(x) || !isCoord(y) || !isCoord(width) || !isCoord(height)) return null;
  const r = /** @type {Rect} */ ({ x, y, width, height });
  return r.width > 0 && r.height > 0 ? r : null;
}

/**
 * Why a collection of one frame gave the result it did. An empty list from `collectHints` has
 * four quick causes that look alike from outside; this names which one fired, so a test that
 * fails only on a slow runner can say it (#605). Pure: chrome records it, nothing reads it to
 * decide.
 * @param {{ queried: boolean, raw: unknown, reply: HintReply | null, live: boolean }} state
 *   `queried`: the frame had an actor to ask; `raw`: what came back (null when the frame did
 *   not answer in time); `reply`: `parseHintReply` of it; `live`: no newer collection
 *   replaced this one
 * @returns {"no-actor" | "no-reply" | "bad-reply" | "superseded" | "no-targets" | "ok"}
 */
export function hintCollectReason({ queried, raw, reply, live }) {
  if (!queried) return "no-actor";
  if (raw === null || raw === undefined) return "no-reply";
  if (!reply) return "bad-reply";
  if (!live) return "superseded";
  return reply.targets.length ? "ok" : "no-targets";
}

/**
 * A `Vimma:CollectHints` reply from a content process, which may be compromised: a fresh copy
 * with only the known fields, each of its exact type and within the caps, or null if anything
 * is wrong. Never throws. The hint counterpart of `parseDescriptor` (editable.mjs). A
 * collection gets only the kind of target it asked for: text blocks for element focus, never
 * a block for `f` or `gF`, so a block is never followed and a link never outlined; an agent's
 * collection (`texts`) only links, with their text; an agent's `vimma_elements` (`elements`) every
 * kind but blocks, each with its description, checked by parseAgentElement, and the frame's forms.
 * @param {unknown} value
 * With `filterTexts` (docs/specs/hint-text-filter.md decision 6) any kind, a hover target too,
 * may carry its text for the filter, at most HINT_FILTER_MAX_TEXT code units.
 * @param {{ blocks?: boolean, texts?: boolean, elements?: boolean, hover?: boolean,
 *   filterTexts?: boolean }} [options]
 *   the collection asked for text blocks, for links with their text (an agent's `f`), for every
 *   element with its description (`vimma_elements`), for hover targets (`gh`), or for each
 *   target's text for the user's text filter
 * @returns {HintReply | null}
 */
export function parseHintReply(
  value,
  { blocks = false, texts = false, elements = false, hover = false, filterTexts = false } = {},
) {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const { targets, frames, ms } = /** @type {Record<string, unknown>} */ (value);
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
    const forms = elements
      ? parseAgentForms(/** @type {Record<string, unknown>} */ (value).forms)
      : null;
    if (elements && !forms) return null;
    if (!Array.isArray(targets) || targets.length > HINT_REPLY_MAX_TARGETS) return null;
    if (!Array.isArray(frames) || frames.length > HINT_REPLY_MAX_FRAMES) return null;
    /** @type {ReplyTarget[]} */
    const outTargets = [];
    const ids = new Set();
    for (const t of [...targets]) {
      if (typeof t !== "object" || t === null) return null;
      const { id, rect, kind, href, text, blockKind, box, agent, hoverKind } =
        /** @type {Record<string, unknown>} */ (t);
      if (!isIndex(id) || ids.has(id)) return null;
      ids.add(id);
      const r = parseRect(rect);
      if (!r || typeof kind !== "string" || !TARGET_KINDS.has(kind)) return null;
      if ((kind === "block") !== blocks) return null;
      if ((kind === "hover") !== hover) return null;
      if (texts && kind !== "link") return null;
      const filterText = filterTexts && text !== undefined;
      if (filterText && (typeof text !== "string" || text.length > HINT_FILTER_MAX_TEXT)) {
        return null;
      }
      if (kind === "hover") {
        if (typeof hoverKind !== "string" || !HOVER_KIND_SET.has(hoverKind)) return null;
        if (href !== undefined || agent !== undefined) return null;
        if (text !== undefined && !filterText) return null;
        if (blockKind !== undefined || box !== undefined) return null;
        /** @type {ReplyTarget} */
        const h = {
          id: /** @type {number} */ (id),
          rect: r,
          kind: "hover",
          hoverKind: /** @type {HoverKind} */ (hoverKind),
        };
        if (filterText) h.text = /** @type {string} */ (text);
        outTargets.push(h);
        continue;
      }
      if (hoverKind !== undefined) return null;
      /** @type {ReplyTarget} */
      const out = {
        id: /** @type {number} */ (id),
        rect: r,
        kind: /** @type {TargetKind} */ (kind),
      };
      if (href !== undefined) {
        if (typeof href !== "string" || href.length > HINT_REPLY_MAX_HREF) return null;
        out.href = href;
      }
      if (filterText) {
        out.text = /** @type {string} */ (text);
      } else if (texts && text !== undefined) {
        if (typeof text !== "string" || text.length > HINT_REPLY_MAX_TEXT) return null;
        out.text = text;
      }
      if (elements) {
        const info = parseAgentElement(agent, /** @type {AgentForm[]} */ (forms).length);
        if (!info) return null;
        out.agent = info;
      }
      if (kind === "block") {
        // A block is clipped by its frame, not by the viewport: its box may start above it.
        const b = parseRect(box);
        if (typeof blockKind !== "string" || !BLOCK_KIND_SET.has(blockKind) || !b) return null;
        if (href !== undefined) return null;
        out.blockKind = /** @type {BlockKind} */ (blockKind);
        out.box = b;
      } else if (blockKind !== undefined || box !== undefined) {
        return null;
      }
      outTargets.push(out);
    }
    /** @type {ReplyFrame[]} */
    const outFrames = [];
    // One entry per frame: a repeated id would have the parent collect one frame many times.
    const frameIds = new Set();
    for (const f of [...frames]) {
      if (typeof f !== "object" || f === null) return null;
      const { id, rect } = /** @type {Record<string, unknown>} */ (f);
      const r = parseRect(rect);
      if (!isIndex(id) || !r || frameIds.has(id)) return null;
      frameIds.add(id);
      outFrames.push({ id: /** @type {number} */ (id), rect: r });
    }
    return forms
      ? { targets: outTargets, frames: outFrames, ms, forms }
      : { targets: outTargets, frames: outFrames, ms };
  } catch {
    return null;
  }
}

/** Longest text a `Vimma:Block` yank may carry (code units): far past any block's. */
export const BLOCK_REPLY_MAX_TEXT = 1 << 24;

/** The `Vimma:Block` ops that focus a block, and so reply its kind, length and box. */
const BLOCK_MOVES = new Set(["focus", "parent", "child", "next", "prev"]);

/**
 * @typedef {{ kind: BlockKind, length: number, box: Rect }} BlockMoved  a block was focused:
 *   its border box in its frame's CSS pixels, unclipped, and its text's length in characters
 * @typedef {BlockMoved | { box: Rect } | { rect: Rect } | { text: string, unselectable: boolean }
 *   | { unselectable: boolean } | LinkUrlsReply} BlockReply
 */

/**
 * A `Vimma:Block` reply (docs/specs/element-focus.md) from a content process, which may be
 * compromised: a fresh copy with only the fields `op` replies, each of its exact type and within
 * the caps, or null. Never throws. `focus`, `parent`, `child`, `next` and `prev` reply the block
 * now focused; `rect` its box; `frame` a subframe's viewport; `yank` the block's text; `select`
 * whether the page marks it unselectable; `links` the URLs of its links (copy-link-url).
 * @param {unknown} value
 * @param {string} op
 * @returns {BlockReply | null}
 */
export function parseBlockReply(value, op) {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const v = /** @type {Record<string, unknown>} */ (value);
    if (BLOCK_MOVES.has(op)) {
      const { kind, length, box } = v;
      const b = parseRect(box);
      if (typeof kind !== "string" || !BLOCK_KIND_SET.has(kind) || !b) return null;
      if (!isIndex(length) || /** @type {number} */ (length) > BLOCK_REPLY_MAX_TEXT) return null;
      return {
        kind: /** @type {BlockKind} */ (kind),
        length: /** @type {number} */ (length),
        box: b,
      };
    }
    switch (op) {
      case "rect": {
        const b = parseRect(v.box);
        return b ? { box: b } : null;
      }
      case "frame": {
        const r = parseRect(v.rect);
        return r ? { rect: r } : null;
      }
      case "yank": {
        const { text, unselectable } = v;
        if (typeof text !== "string" || text.length > BLOCK_REPLY_MAX_TEXT) return null;
        if (typeof unselectable !== "boolean") return null;
        return { text, unselectable };
      }
      case "select": {
        const { unselectable } = v;
        return typeof unselectable === "boolean" ? { unselectable } : null;
      }
      case "links":
        return parseLinkUrlsReply(v);
    }
    return null;
  } catch {
    return null;
  }
}
