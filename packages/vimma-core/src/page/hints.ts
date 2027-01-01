/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Link hints: label generation, target ordering and the hint-mode key handling.
 * See docs/specs/m1-core-logic.md § Hints.
 */

import type { Chord } from "../keys/keys.ts";
import type { BlockKind } from "./blocks.ts";
import type { LinkUrlsReply } from "./link-urls.ts";
import type { AgentElementInfo, AgentForm } from "../agent/agent-element.ts";

import { ACTIONS } from "../keys/actions.ts";
import { BLOCK_KINDS } from "./blocks.ts";
import { stripInvisible } from "./pdf.ts";
import { parseLinkUrlsReply } from "./link-urls.ts";
import { parseAgentElement, parseAgentForms } from "../agent/agent-element.ts";
import { clusterWidth, graphemes, textWidth } from "../text/textwidth.ts";

export type Rect = { x: number; y: number; width: number; height: number };
export type Target = { rect: Rect };
export type HintAction =
  | "hint.follow"
  | "hint.follow_new_tab"
  | "hint.follow_new_tab_fg"
  | "hint.element"
  | "hint.show_target"
  | "hint.copy_target"
  | "hint.hover";
export type Hint<T extends Target = Target> = { label: string; target: T };
/** a target and its text, folded */
export type FilterEntry<T extends Target = Target> = { target: T; folded: string };
/**
 * A hint session. With text filtering (docs/specs/hint-text-filter.md) it also has `text`,
 * `filter` (the characters typed, as typed), `all` (every target in reading order) and `hints`
 * holds only the targets whose text contains the filter, numbered over HINT_FILTER_DIGITS;
 * `typed` is then the digits typed. A label session has none of the extra fields.
 */
export type HintState<T extends Target = Target> = {
  action: HintAction;
  chars: string;
  typed: string;
  hints: readonly Hint<T>[];
  text?: true;
  filter?: string;
  all?: readonly FilterEntry<T>[];
};
/**
 * `switch`: a new tab opened by the select is selected (docs/specs/follow-link-switch.md).
 * `renumber`: the filter changed, so the hints shown and their numbers did.
 * `byFilter`: a filter key left this one target (hint-text-filter behaviour 5), so the host
 * swallows the keys that finish the word (decision 10).
 */
export type HintResult<T extends Target = Target> =
  | { kind: "cancel" }
  | { kind: "ignored" }
  | { kind: "narrow"; visible: number }
  | { kind: "renumber"; visible: number }
  | {
      kind: "select";
      action: HintAction;
      target: T;
      label: string;
      switch: boolean;
      byFilter?: true;
    };

export type HintErrorCode = "bad-charset" | "bad-count" | "bad-action" | "no-targets";

export class HintError extends Error {
  // `declare`, because a plain field declaration survives type erasure (ADR-027, decision 5).
  declare code: HintErrorCode;

  constructor(code: HintErrorCode, message: string) {
    super(message);
    this.name = "HintError";
    this.code = code;
  }
}

/** The home row. No `;`: Nordic and German layouts put other letters there. */
export const DEFAULT_HINT_CHARS = "asdfghjkl";

export const HINT_ACTIONS: readonly HintAction[] = Object.freeze([
  "hint.follow",
  "hint.follow_new_tab",
  "hint.follow_new_tab_fg",
  "hint.element",
  "hint.show_target",
  "hint.copy_target",
  "hint.hover",
]);

function checkChars(chars: string) {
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
 */
export function hintLabels(n: number, chars = DEFAULT_HINT_CHARS): string[] {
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

const byPosition = (a: Target, b: Target) =>
  a.rect.y - b.rect.y ||
  a.rect.x - b.rect.x ||
  a.rect.height - b.rect.height ||
  a.rect.width - b.rect.width;

/**
 * Reading order: rows top to bottom, each left to right. A target joins the current row while
 * its top is above the vertical centre of the row's first target.
 */
export function orderTargets<T extends Target>(targets: readonly T[]): T[] {
  const sorted = [...targets].sort(byPosition);
  const rows: T[][] = [];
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
 */
export function foldHintText(s: string) {
  return s.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").replace(/\s+/g, " ");
}

/**
 * Whether a key types into the filter (the spec's "Key by key"): one character other than a
 * digit, or `space`, without ctrl, alt or meta. The host uses it to keep these keys out of the
 * last keys (decision 18).
 */
export function isFilterKey(chord: Chord) {
  if (chord.ctrl || chord.alt || chord.meta) return false;
  if (chord.key === "space") return true;
  return [...chord.key].length === 1 && !/^[0-9]$/.test(chord.key);
}

/**
 * A text-filtering session over `all` with `filter`: the matching targets numbered from the
 * first digit, no digit typed.
 */
function textState<T extends Target>(
  action: HintAction,
  all: readonly FilterEntry<T>[],
  filter: string,
): HintState<T> {
  const needle = foldHintText(filter);
  const shown = all.filter((e) => e.folded.includes(needle));
  const labels = hintLabels(shown.length, HINT_FILTER_DIGITS);
  return Object.freeze({
    action,
    chars: HINT_FILTER_DIGITS,
    typed: "",
    hints: Object.freeze(
      shown.map((e, i) => Object.freeze({ label: labels[i]!, target: e.target })),
    ),
    text: true,
    filter,
    all,
  });
}

/**
 * Every target in reading order with its folded text; a target without text has "".
 */
const filterEntries = <T extends Target & { text?: string }>(
  targets: readonly T[],
): readonly FilterEntry<T>[] =>
  Object.freeze(
    orderTargets(targets).map((target) =>
      Object.freeze({ target, folded: foldHintText(target.text ?? "").trim() }),
    ),
  );

/**
 * A new hint session. `filter: "text"` (docs/specs/hint-text-filter.md) numbers the targets
 * over HINT_FILTER_DIGITS whatever `chars` is, and filters them by their `text`.
 */
export function startHints<T extends Target & { text?: string }>(
  targets: readonly T[],
  {
    action,
    chars = DEFAULT_HINT_CHARS,
    // Stryker disable next-line StringLiteral: only a filter of "text" is read
    filter = "label",
  }: { action: string; chars?: string; filter?: "label" | "text" },
): HintState<T> {
  if (!(HINT_ACTIONS as readonly string[]).includes(action)) {
    throw new HintError("bad-action", `not a hint action: "${action}"`);
  }
  // hint_chars is not read in text filtering (decision 4), so its labels are not built.
  if (filter === "text") {
    if (targets.length === 0) throw new HintError("no-targets", "no hint targets");
    return textState(action as HintAction, filterEntries(targets), "");
  }
  const labels = hintLabels(targets.length, chars);
  if (targets.length === 0) throw new HintError("no-targets", "no hint targets");
  const hints = orderTargets(targets).map((target, i) =>
    Object.freeze({ label: labels[i]!, target }),
  );
  return Object.freeze({
    action: action as HintAction,
    chars,
    typed: "",
    hints: Object.freeze(hints),
  });
}

/**
 * The hints still on screen: those whose label starts with what was typed.
 */
export function visibleHints<T extends Target>(state: HintState<T>): Hint<T>[] {
  return state.hints.filter((h) => h.label.startsWith(state.typed));
}

/**
 * `label` with its last character upper-cased, or null when that character has no one-character
 * upper case (a digit, punctuation, ß), which no Shift on that key types
 * (docs/specs/follow-link-switch.md, open question 1 answered (a)).
 */
export function upperLast(label: string): string | null {
  const chars = [...label];
  const last = chars.pop();
  if (last === undefined) return null;
  const up = last.toUpperCase();
  return [...up].length === 1 && up !== last && up.toLowerCase() === last
    ? chars.join("") + up
    : null;
}

/**
 * What a new-tab follow (`gF`) says in the status bar when it will not open the chosen link in a
 * new tab: one that is not `http:`, `https:` or `file:`, or one the page may not load
 * (VimmaActors.openInNewTab). Said rather than nothing, so the key does not look broken.
 * @param keysOf  the keys that run an action from a page (setup-steps stepKeys over the keymap in
 *   force), so the notice names the key as config.toml binds it
 */
export function newTabRefusal(
  action: HintAction,
  keysOf: (name: string) => readonly string[],
): string {
  // Stryker disable next-line OptionalChaining: each HintAction is an ACTIONS id (hints-edges test)
  const name = ACTIONS.find((a) => a.id === action)?.name;
  const key = name ? keysOf(name)[0] : undefined;
  return key
    ? `${key} opens only web and file links in a new tab`
    : "only web and file links open in a new tab";
}

/**
 * The case a hint session's labels are drawn in. `gF` reads the case of the last key typed (lower
 * case opens in the background, upper case goes there), so its labels are drawn lower case, the
 * background form: typing what is drawn does what `gF` is for. The other actions ignore case, and
 * their labels are drawn upper case, which reads better at the labels' small size.
 */
export function hintLabelCase(action: HintAction): "lower" | "upper" {
  return action === "hint.follow_new_tab" ? "lower" : "upper";
}

/**
 * A session over new targets, after a wheel moved them (decision 13): a text session keeps its
 * filter, unless it matches none of them, and drops its digits; nothing is selected, even when
 * one target is left. A label session starts again with its characters.
 */
export function refilterHints<T extends Target & { text?: string }>(
  state: HintState<T>,
  targets: readonly T[],
): HintState<T> {
  if (!state.text) return startHints(targets, { action: state.action, chars: state.chars });
  const next = startHints(targets, { action: state.action, filter: "text" });
  const kept = textState(state.action, next.all!, state.filter ?? "");
  return kept.hints.length ? kept : next;
}

/**
 * What the status bar shows of a hint session: its action and the first label still on screen;
 * with text filtering also the filter, how many targets it leaves and how many there are.
 * @param state any target type: only labels are read
 */
export function hintStatus(state: HintState):
  | { action: HintAction; label: string | null }
  | {
      action: HintAction;
      label: string | null;
      text: true;
      filter: string;
      shown: number;
      all: number;
    } {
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
 * arrives lower case with shift set, keys.ts normaliseKey). The keys before it only narrow.
 */
function switches(action: HintAction, chord: Chord) {
  if (action === "hint.follow_new_tab_fg") return true;
  return action === "hint.follow_new_tab" && chord.shift && upperLast(chord.key) !== null;
}

const IGNORED = Object.freeze<{ kind: "ignored" }>({ kind: "ignored" });
const CANCEL = Object.freeze<{ kind: "cancel" }>({ kind: "cancel" });

/**
 * One key in hint mode.
 */
export function hintKey<T extends Target>(
  state: HintState<T>,
  chord: Chord,
): { state: HintState<T>; result: HintResult<T> } {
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
    const hit = visible[0]!;
    return {
      state: next,
      result: Object.freeze({
        kind: "select",
        action: state.action,
        target: hit.target,
        label: hit.label,
        switch: switches(state.action, chord),
      }),
    };
  }
  return { state: next, result: narrow(next) };
}

/** @param state any target type: only labels are read */
const narrow = (state: HintState): { kind: "narrow"; visible: number } =>
  Object.freeze({ kind: "narrow", visible: visibleHints(state).length });

function selectHint<T extends Target>(
  state: HintState<T>,
  hit: Hint<T>,
  byFilter: boolean,
): HintResult<T> {
  // A number has no upper case and the filter ignores case: only the switching action switches
  // (decision 9).
  const result: Extract<HintResult<T>, { kind: "select" }> = {
    kind: "select",
    action: state.action,
    target: hit.target,
    label: hit.label,
    switch: state.action === "hint.follow_new_tab_fg",
  };
  return Object.freeze(byFilter ? { ...result, byFilter: true } : result);
}

/**
 * A key in a text-filtering session (the spec's "Key by key"); modifiers and Esc are handled
 * before it.
 */
function textKey<T extends Target>(
  state: HintState<T>,
  chord: Chord,
): { state: HintState<T>; result: HintResult<T> } {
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
    // Stryker disable next-line OptionalChaining: read only when one hint is visible
    if (visible.length === 1 && visible[0]?.label === next.typed) {
      return { state: next, result: selectHint(next, visible[0]!, false) };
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
    return { state: next, result: selectHint(next, next.hints[0]!, true) };
  }
  return { state: next, result: renumber(next) };
}

/** @param state any target type: only the count is read */
const renumber = (state: HintState): { kind: "renumber"; visible: number } =>
  Object.freeze({ kind: "renumber", visible: state.hints.length });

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
/**
 * Most elements one frame reads, counted or skipped, for an agent list's off-screen count
 * (docs/specs/agent-browser-parity.md behaviour 8), so that a page of many elements cannot make
 * the list slow; a count that stopped there, or at its time limit, is marked `capped`.
 */
export const OFFSCREEN_MAX_READS = 5000;
/**
 * How many elements the off-screen walk reads between looks at its clock, the first look
 * included. Its time limit is wall time, which a pause of the page's process on a busy machine
 * spends too: a page of fewer elements than this, whose reading cannot make the list slow, is
 * counted whole however late the walk runs, and a slow page overruns its time by at most this
 * many reads.
 */
export const OFFSCREEN_CLOCK_READS = 64;
/**
 * Most elements off screen one frame gives for an agent's list asked with a `query`
 * (docs/specs/agent-browser-parity.md P14), and most the list holds of all frames together: a
 * query reaches the whole page, and its matches past these are counted, not listed.
 */
export const OFFSCREEN_QUERY_MAX = 50;
/** Longest href a link target may carry (for `gF`). */
export const HINT_REPLY_MAX_HREF = 8192;
/** Longest link text a target may carry (an agent's `f`, docs/specs/mcp-drive.md D12). */
export const HINT_REPLY_MAX_TEXT = 512;
/**
 * Coordinates beyond this are not on any screen; a reply that holds one is refused, so a frame
 * leaves out an element off screen further away than this (P14).
 */
export const HINT_MAX_COORD = 1e6;
const MAX_COORD = HINT_MAX_COORD;
const TARGET_KINDS: ReadonlySet<string> = new Set(["link", "input", "click", "block", "hover"]);
const BLOCK_KIND_SET: ReadonlySet<string> = new Set(BLOCK_KINDS);

export type TargetKind = "link" | "input" | "click" | "block" | "hover";
/**
 * What made an element a hover target (docs/specs/hover.md decision 4): one of `f`'s kinds, a
 * hover listener or attribute, or a text block.
 */
export type HoverKind = "link" | "click" | "input" | "listener" | "block";
export const HOVER_KINDS: readonly HoverKind[] = Object.freeze([
  "link",
  "click",
  "input",
  "listener",
  "block",
]);
const HOVER_KIND_SET: ReadonlySet<string> = new Set(HOVER_KINDS);
/** The kinds that yield to a hover target inside them ("innermost wins", decision 4). */
const YIELDING = new Set(["listener", "block"]);

/**
 * Which hover candidates get a label (docs/specs/hover.md decision 4, "innermost wins"): a text
 * block or a listener element that holds another candidate gets none, so a paragraph with a link
 * is labelled on the link alone; `f`'s own targets (links, buttons, fields) keep theirs, as `f`
 * labels them. Each candidate names the nearest candidate around it by index (-1: none).
 * @returns whether each keeps its label
 */
export function innermostHover(
  candidates: readonly { kind: HoverKind; parent: number }[],
): boolean[] {
  // Stryker disable next-line ArrowFunction: undefined and false both read as not held
  const holds = candidates.map(() => false);
  candidates.forEach((c, i) => {
    // Every candidate around this one holds it; a loop in what a child sent stops at a repeat.
    const seen = new Set([i]);
    for (let p = c.parent; Number.isInteger(p) && p >= 0 && p < candidates.length;) {
      if (seen.has(p)) break;
      seen.add(p);
      holds[p] = true;
      p = candidates[p]!.parent;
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
 */
export function hoverStatusText(text: string) {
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
 */
export function parseHoverReply(value: unknown): { hovered: boolean; text: string } | null {
  try {
    // Stryker disable next-line ConditionalExpression,LogicalOperator: a number or an array has no
    // boolean hovered, and destructuring null throws into the catch: null either way
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const { hovered, text } = value as Record<string, unknown>;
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
 */
export type ReplyTarget = {
  id: number;
  rect: Rect;
  kind: TargetKind;
  href?: string;
  text?: string;
  blockKind?: BlockKind;
  box?: Rect;
  agent?: AgentElementInfo;
  hoverKind?: HoverKind;
  /**
   * An agent's list asked with a `query` (agent-browser-parity P14): a match wholly above or
   * below the frame's viewport, its `rect` its first box there, not clipped.
   */
  offscreen?: true;
};
export type ReplyFrame = { id: number; rect: Rect };
/**
 * How many elements of the kinds an agent's list holds are wholly above and below the frame's
 * viewport (agent-browser-parity behaviour 8); `capped` when the frame stopped reading at
 * OFFSCREEN_MAX_READS or its time limit, so the counts are a floor. Each frame counts against its
 * own viewport, and a frame's counts are the page's word, of whatever site the frame is.
 */
export type OffscreenCount = { above: number; below: number; capped?: true };

export type HintReply = {
  targets: ReplyTarget[];
  frames: ReplyFrame[];
  ms: number;
  forms?: AgentForm[];
  offscreen?: OffscreenCount;
  /**
   * An agent's list: how many nameless elements the frame left out past the cap of their run
   * (agent-runs NAMELESS_RUN_MAX; m1-hints, "Follow-up: parts of a listening container").
   */
  alike?: number;
  /**
   * An agent's list: the frame still holds the collection the agent's labels name, beside this
   * one (agent-browser-parity P14, since changed).
   */
  kept?: true;
};

/**
 * A frame's off-screen count from a content process: a fresh copy of two counts that together
 * stay within OFFSCREEN_MAX_READS, `capped` only as true; null for anything else.
 */
export function parseOffscreen(value: unknown): OffscreenCount | null {
  if (typeof value !== "object" || value === null) return null;
  const { above, below, capped } = value as Record<string, unknown>;
  if (!isIndex(above) || !isIndex(below)) return null;
  if ((above as number) + (below as number) > OFFSCREEN_MAX_READS) return null;
  if (capped !== undefined && capped !== true) return null;
  const out: OffscreenCount = { above: above as number, below: below as number };
  if (capped) out.capped = true;
  return out;
}

const isIndex = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0;

// The statement stays on one line: the Stryker comment covers the line after it only.
// prettier-ignore
// Stryker disable next-line LogicalOperator: Number.isFinite is false for anything but a number,
// and Infinity fails the bound
const isCoord = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && Math.abs(n) < MAX_COORD;

function parseRect(value: unknown): Rect | null {
  if (
    typeof value !== "object" ||
    // Stryker disable next-line ConditionalExpression: destructuring null throws, and every caller
    // catches that into null
    value === null
  ) {
    return null;
  }
  const { x, y, width, height } = value as Record<string, unknown>;
  if (!isCoord(x) || !isCoord(y) || !isCoord(width) || !isCoord(height)) return null;
  const r: Rect = { x, y, width, height };
  return r.width > 0 && r.height > 0 ? r : null;
}

/**
 * Why a collection of one frame gave the result it did. An empty list from `collectHints` has
 * four quick causes that look alike from outside; this names which one fired, so a test that
 * fails only on a slow runner can say it (#605). Pure: chrome records it, nothing reads it to
 * decide.
 * @param state `queried`: the frame had an actor to ask; `raw`: what came back (null when the
 *   frame did not answer in time); `reply`: `parseHintReply` of it; `live`: no newer collection
 *   replaced this one
 */
export function hintCollectReason({
  queried,
  raw,
  reply,
  live,
}: {
  queried: boolean;
  raw: unknown;
  reply: HintReply | null;
  live: boolean;
}): "no-actor" | "no-reply" | "bad-reply" | "superseded" | "no-targets" | "ok" {
  if (!queried) return "no-actor";
  if (raw === null || raw === undefined) return "no-reply";
  if (!reply) return "bad-reply";
  if (!live) return "superseded";
  return reply.targets.length ? "ok" : "no-targets";
}

/**
 * A `Vimma:CollectHints` reply from a content process, which may be compromised: a fresh copy
 * with only the known fields, each of its exact type and within the caps, or null if anything
 * is wrong. Never throws. The hint counterpart of `parseDescriptor` (editable.ts). A
 * collection gets only the kind of target it asked for: text blocks for element focus, never
 * a block for `f` or `gF`, so a block is never followed and a link never outlined; an agent's
 * collection (`texts`) only links, with their text; an agent's `vimma_elements` (`elements`) every
 * kind but blocks, each with its description, checked by parseAgentElement, and the frame's forms.
 * With `filterTexts` (docs/specs/hint-text-filter.md decision 6) any kind, a hover target too,
 * may carry its text for the filter, at most HINT_FILTER_MAX_TEXT code units.
 * An element collection asked with a `query` (`whole`) may give, after what is on screen, at
 * most OFFSCREEN_QUERY_MAX matches off screen, each marked `offscreen` (agent-browser-parity
 * P14); no other collection gives one.
 * @param options the collection asked for text blocks, for links with their text (an agent's
 *   `f`), for every element with its description (`vimma_elements`), for hover targets (`gh`), or
 *   for each target's text for the user's text filter; `whole`: an element collection asked
 *   with a query
 */
export function parseHintReply(
  value: unknown,
  {
    blocks = false,
    texts = false,
    elements = false,
    hover = false,
    filterTexts = false,
    whole = false,
  }: {
    blocks?: boolean;
    texts?: boolean;
    elements?: boolean;
    hover?: boolean;
    filterTexts?: boolean;
    whole?: boolean;
  } = {},
): HintReply | null {
  try {
    if (
      typeof value !== "object" ||
      // Stryker disable next-line ConditionalExpression: destructuring null throws, and the catch
      // returns null
      value === null ||
      Array.isArray(value)
    ) {
      return null;
    }
    const { targets, frames, ms } = value as Record<string, unknown>;
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
    const forms = elements ? parseAgentForms((value as Record<string, unknown>).forms) : null;
    if (elements && !forms) return null;
    const rawOffscreen = (value as Record<string, unknown>).offscreen;
    const offscreen = rawOffscreen === undefined ? undefined : parseOffscreen(rawOffscreen);
    // Only an agent's element collection counts what is off screen.
    if (offscreen === null || (offscreen && !elements)) return null;
    const kept = (value as Record<string, unknown>).kept;
    if (kept !== undefined && (kept !== true || !elements)) return null;
    // Only an agent's element collection cuts runs, and never more than a frame may send.
    const alike = (value as Record<string, unknown>).alike;
    if (
      alike !== undefined &&
      (!elements ||
        !isIndex(alike) ||
        (alike as number) < 1 ||
        (alike as number) > HINT_REPLY_MAX_TARGETS)
    ) {
      return null;
    }
    if (!Array.isArray(targets) || targets.length > HINT_REPLY_MAX_TARGETS) return null;
    if (!Array.isArray(frames) || frames.length > HINT_REPLY_MAX_FRAMES) return null;
    const outTargets: ReplyTarget[] = [];
    const ids = new Set();
    let offscreenTargets = 0;
    for (const t of [...targets]) {
      if (
        typeof t !== "object" ||
        // Stryker disable next-line ConditionalExpression: destructuring null throws, and the catch
        // returns null
        t === null
      ) {
        return null;
      }
      const { id, rect, kind, href, text, blockKind, box, agent, hoverKind } = t as Record<
        string,
        unknown
      >;
      const off = (t as Record<string, unknown>).offscreen;
      if (off !== undefined) {
        if (off !== true || !elements || !whole) return null;
        if (++offscreenTargets > OFFSCREEN_QUERY_MAX) return null;
      }
      if (!isIndex(id) || ids.has(id)) return null;
      ids.add(id);
      const r = parseRect(rect);
      if (
        !r ||
        // Stryker disable next-line ConditionalExpression: TARGET_KINDS holds only strings
        typeof kind !== "string" ||
        !TARGET_KINDS.has(kind)
      ) {
        return null;
      }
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
        const h: ReplyTarget = {
          id: id as number,
          rect: r,
          kind: "hover",
          hoverKind: hoverKind as HoverKind,
        };
        if (filterText) h.text = text as string;
        outTargets.push(h);
        continue;
      }
      if (hoverKind !== undefined) return null;
      const out: ReplyTarget = {
        id: id as number,
        rect: r,
        kind: kind as TargetKind,
      };
      if (href !== undefined) {
        if (typeof href !== "string" || href.length > HINT_REPLY_MAX_HREF) return null;
        out.href = href;
      }
      if (filterText) {
        out.text = text as string;
      } else if (texts && text !== undefined) {
        if (typeof text !== "string" || text.length > HINT_REPLY_MAX_TEXT) return null;
        out.text = text;
      }
      if (elements) {
        const info = parseAgentElement(agent, forms!.length);
        if (!info) return null;
        out.agent = info;
      }
      if (off) out.offscreen = true;
      if (kind === "block") {
        // A block is clipped by its frame, not by the viewport: its box may start above it.
        const b = parseRect(box);
        if (typeof blockKind !== "string" || !BLOCK_KIND_SET.has(blockKind) || !b) return null;
        if (href !== undefined) return null;
        out.blockKind = blockKind as BlockKind;
        out.box = b;
      } else if (blockKind !== undefined || box !== undefined) {
        return null;
      }
      outTargets.push(out);
    }
    const outFrames: ReplyFrame[] = [];
    // One entry per frame: a repeated id would have the parent collect one frame many times.
    const frameIds = new Set();
    for (const f of [...frames]) {
      if (
        typeof f !== "object" ||
        // Stryker disable next-line ConditionalExpression: destructuring null throws, and the catch
        // returns null
        f === null
      ) {
        return null;
      }
      const { id, rect } = f as Record<string, unknown>;
      const r = parseRect(rect);
      if (!isIndex(id) || !r || frameIds.has(id)) return null;
      frameIds.add(id);
      outFrames.push({ id: id as number, rect: r });
    }
    const reply: HintReply = { targets: outTargets, frames: outFrames, ms };
    if (forms) reply.forms = forms;
    if (offscreen) reply.offscreen = offscreen;
    if (kept) reply.kept = true;
    if (alike !== undefined) reply.alike = alike as number;
    return reply;
  } catch {
    return null;
  }
}

/** Longest text a `Vimma:Block` yank may carry (code units): far past any block's. */
export const BLOCK_REPLY_MAX_TEXT = 1 << 24;

/** The `Vimma:Block` ops that focus a block, and so reply its kind, length and box. */
const BLOCK_MOVES = new Set(["focus", "parent", "child", "next", "prev"]);

/**
 * A block was focused: its border box in its frame's CSS pixels, unclipped, and its text's length
 * in characters.
 */
export type BlockMoved = { kind: BlockKind; length: number; box: Rect };
export type BlockReply =
  | BlockMoved
  | { box: Rect }
  | { rect: Rect }
  | { text: string; unselectable: boolean }
  | { unselectable: boolean }
  | LinkUrlsReply;

/**
 * A `Vimma:Block` reply (docs/specs/element-focus.md) from a content process, which may be
 * compromised: a fresh copy with only the fields `op` replies, each of its exact type and within
 * the caps, or null. Never throws. `focus`, `parent`, `child`, `next` and `prev` reply the block
 * now focused; `rect` its box; `frame` a subframe's viewport; `yank` the block's text; `select`
 * whether the page marks it unselectable; `links` the URLs of its links (copy-link-url).
 */
export function parseBlockReply(value: unknown, op: string): BlockReply | null {
  try {
    if (
      typeof value !== "object" ||
      // Stryker disable next-line ConditionalExpression: null fails every op's check below, or
      // throws on a field read into the catch
      value === null ||
      Array.isArray(value)
    ) {
      return null;
    }
    const v = value as Record<string, unknown>;
    if (BLOCK_MOVES.has(op)) {
      const { kind, length, box } = v;
      const b = parseRect(box);
      if (typeof kind !== "string" || !BLOCK_KIND_SET.has(kind) || !b) return null;
      if (!isIndex(length) || (length as number) > BLOCK_REPLY_MAX_TEXT) return null;
      return {
        kind: kind as BlockKind,
        length: length as number,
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
