/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// How long an agent's step waits for the page (docs/specs/mcp-forms.md F11, F12; issue #579).
// The frame's child watches its document for changes and the requests the step started, and
// asks quietVerdict when the page counts as settled.

export const AGENT_WAITS = Object.freeze({
  /** A page that changed after a step counts as settled once it has not changed for this long. */
  quiet: 250,
  /**
   * How long a page that has changed nothing yet is waited for: a hidden tab's page timers fire
   * at most once a second (dom.min_background_timeout_value), and an agent's tab is hidden, so a
   * page that updates itself from a timer does so just after a second. A result saying nothing
   * changed when the page was about to is what made agents click twice (#510).
   */
  still: 1300,
  /** The most a step waits for its page to go quiet: one that never does (a ticker) is busy. */
  busy: 2000,
  /** A new page counts as ready once it has not changed for this long after DOMContentLoaded. */
  readyQuiet: 200,
  /** The most that wait after DOMContentLoaded lasts. */
  readyBusy: 1000,
  /**
   * Issue #2806: how long vimma_elements waits for a page that is still loading to be ready
   * (`readyQuiet`, `readyBusy`) before it lists the page as it is and says it was loading. A
   * vimma_open returns once its tab shows the page, which can be before the page's body has
   * come; shorter than a step's own load wait, because the agent can ask again.
   */
  elementsReady: 10000,
  /**
   * docs/specs/agent-browser-parity-2.md behaviour 22 (decision 28): before a step's element
   * list, how long after its last change the page must stay unchanged, with no request open
   * that the step started. Just over a hidden tab's timer interval (`still`), so that a view a
   * script swaps in from a timer after the step's own change, which a step's settle (`quiet`)
   * does not wait for, is listed.
   */
  listQuiet: 1100,
  /** How long a page that has not changed at all since the step must stay so before its list. */
  listStill: 300,
  /** The most the list waits for the page: one that never goes quiet is listed as it is then. */
  listBusy: 2500,
});

/**
 * Whether a frame has settled: "quiet" once it has not changed for `quiet` ms since its last
 * change (or, with no change yet, for `still` ms) and no request the step started is still
 * open; "busy" when `max` ms have passed regardless; null to keep waiting.
 * @param now  `elapsed`: ms since the wait began; `sinceChange`: ms since the last change, null
 *   for none
 */
export function quietVerdict(
  {
    elapsed,
    sinceChange,
    netBusy,
  }: { elapsed: number; sinceChange: number | null; netBusy: boolean },
  { quiet, still, max }: { quiet: number; still: number; max: number },
): "quiet" | "busy" | null {
  if (!Number.isFinite(elapsed) || elapsed >= max) return "busy";
  if (netBusy) return null;
  if (sinceChange === null) return elapsed >= still ? "quiet" : null;
  return sinceChange >= quiet ? "quiet" : null;
}

/**
 * An agent's `vimma_wait` (docs/specs/agent-browser-parity.md behaviour 10): at most `maxS`
 * seconds, `defaultS` unless the call asks; the page is looked at every `everyMs`, each frame
 * given `frameMs` to answer; a text of at most `maxText` characters, as an element list's
 * `query`. The wait is bounded so that it never holds a call past vimma-ctl's own deadline, and
 * the probe's period keeps a page's process from working for the wait more than for itself.
 */
export const AGENT_WAIT_FOR = Object.freeze({
  maxS: 30,
  defaultS: 10,
  everyMs: 250,
  frameMs: 2000,
  maxText: 200,
});

/** NFKC, case-folded, every run of white space one space, trimmed: how a wait's text compares. */
const folded = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Whether `text` is in a page's rendered text `page` (behaviour 10): as a run of characters,
 * ignoring case, NFKC forms and how much white space separates the words, because a page breaks
 * and spaces its text as its layout needs and the agent writes it as it reads it. A text of only
 * white space is on no page.
 */
export function textOnPage(page: string, text: string): boolean {
  const wanted = folded(text);
  return wanted !== "" && folded(page).includes(wanted);
}

/**
 * `ms` as seconds to one decimal, rounded half up by whole numbers, so that vimma-ctl
 * (mcp/render.rs, `wait_seconds`) writes the same digits; a float's own rounding differs between
 * the two languages at a half.
 */
export function waitSeconds(ms: number): string {
  const tenths = Math.floor((ms + 50) / 100);
  return `${Math.floor(tenths / 10)}.${tenths % 10}`;
}

/**
 * What ended an agent's `vimma_wait` (docs/specs/agent-browser-parity-2.md behaviour 11), in the
 * order a look checks them: the text appeared, an element matches `query`, the `text_gone` text
 * went, no element matches `query_gone`, the element `changes` names changed.
 */
export const WAIT_FOUND = Object.freeze([
  "text",
  "element",
  "text_gone",
  "query_gone",
  "changes",
] as const);
export type WaitFound = (typeof WAIT_FOUND)[number];

/**
 * The fields of an element's line that `changes` compares (behaviour 10, decision 9): its text,
 * its caption and its state. A field's typed value and a select's chosen value are not state:
 * `value` counts only as a slider's number and `selected` only as `aria-selected`'s boolean
 * (behaviour 3), so that a wait never times what the user types.
 */
export const CHANGE_FIELDS = Object.freeze([
  "text",
  "caption",
  "checked",
  "disabled",
  "selected",
  "expanded",
  "pressed",
  "active",
  "value",
  "min",
  "max",
] as const);
/** What `changes` names when the element left the screen: removed, hidden, or shown again. */
export const CHANGE_GONE = Object.freeze(["removed", "hidden", "shown"] as const);

/** An element's line as `changes` compares it: only CHANGE_FIELDS, each of its shape. */
export type ChangeLine = Partial<Record<(typeof CHANGE_FIELDS)[number], string | number | boolean>>;

/**
 * The shape each compared field must have; any other is left out, as the list would. A number is
 * checked by `Number.isFinite` alone, which is false for anything that is not a number.
 */
const CHANGE_SHAPES: Record<(typeof CHANGE_FIELDS)[number], (v: unknown) => boolean> = {
  text: (v) => typeof v === "string",
  caption: (v) => typeof v === "string",
  checked: (v) => typeof v === "boolean" || v === "mixed",
  disabled: (v) => typeof v === "boolean",
  selected: (v) => typeof v === "boolean",
  expanded: (v) => typeof v === "boolean",
  pressed: (v) => typeof v === "boolean" || v === "mixed",
  active: (v) => typeof v === "boolean",
  value: (v) => Number.isFinite(v),
  min: (v) => Number.isFinite(v),
  max: (v) => Number.isFinite(v),
};

/**
 * The line `changes` compares, from an element's description as its list gives it
 * (agent-element.ts): the compared fields of their shapes only, or null for a sensitive field,
 * which no wait watches (decision 9).
 */
export function changeLine(info: Record<string, unknown>): ChangeLine | null {
  if (info.sensitive === true) return null;
  const line: ChangeLine = {};
  for (const key of CHANGE_FIELDS) {
    const v = info[key];
    // A missing field fails every shape, so it needs no check of its own.
    if (CHANGE_SHAPES[key](v)) line[key] = v as string | number | boolean;
  }
  return line;
}

/** The names of the fields whose values differ between two lines, in CHANGE_FIELDS' order. */
export function lineChanges(before: ChangeLine, after: ChangeLine): string[] {
  return CHANGE_FIELDS.filter((key) => before[key] !== after[key]);
}

/** Which conditions a wait was asked for. */
export type WaitAsked = {
  text?: boolean;
  query?: boolean;
  textGone?: boolean;
  queryGone?: boolean;
  changes?: boolean;
};
/**
 * One look's answers: whether the text is on the page, whether an element matches `query`,
 * whether the `text_gone` text is on the page, whether an element matches `query_gone`, and
 * which fields of the watched element changed; null or missing where the page did not answer.
 */
export type WaitLook = {
  text?: boolean | null;
  element?: boolean | null;
  textGone?: boolean | null;
  queryGone?: boolean | null;
  changed?: string[] | null;
};
export type WaitEnd = { found: WaitFound; absent?: true; changed?: string[] };

/**
 * Whether a look ends the wait (behaviour 11, decision 10): the first asked condition that
 * holds, in WAIT_FOUND's order, or null. A `gone` condition holds only on a look that answered
 * that the text or the match is not there, so a frame that did not answer ends nothing; when no
 * earlier look saw it there (`seen`), it ends the wait as `absent`, since the text was never
 * there as far as the wait can tell, even after looks that did not answer.
 */
export function waitEnd(
  asked: WaitAsked,
  look: WaitLook,
  seen: { textGone?: boolean; queryGone?: boolean },
): WaitEnd | null {
  if (asked.text && look.text === true) return { found: "text" };
  if (asked.query && look.element === true) return { found: "element" };
  const gone = (found: "text_gone" | "query_gone", was?: boolean): WaitEnd =>
    was ? { found } : { found, absent: true };
  if (asked.textGone && look.textGone === false) return gone("text_gone", seen.textGone);
  if (asked.queryGone && look.queryGone === false) return gone("query_gone", seen.queryGone);
  if (asked.changes && look.changed?.length) return { found: "changes", changed: look.changed };
  return null;
}

/** A frame's answer for the element a `changes` wait watches: its line, removed, or sensitive. */
export type LineReply =
  { line: ChangeLine; shown: boolean } | { removed: true } | { sensitive: true };

/**
 * A frame's reply for a watched element (behaviour 10, decision 9), checked as any reply from a
 * content process: its line of CHANGE_FIELDS only, each of its shape, and whether it is
 * rendered; or that it was removed, or is a sensitive field; null for anything else.
 */
export function parseLineReply(raw: unknown): LineReply | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const keys = Object.keys(r);
  if (keys.length === 1 && r.removed === true) return { removed: true };
  if (keys.length === 1 && r.sensitive === true) return { sensitive: true };
  if (keys.length !== 2 || typeof r.shown !== "boolean") return null;
  const line = r.line;
  if (typeof line !== "object" || line === null || Array.isArray(line)) return null;
  const given = line as Record<string, unknown>;
  const checked = changeLine(given);
  if (!checked || Object.keys(checked).length !== Object.keys(given).length) return null;
  return { line: checked, shown: r.shown };
}

/**
 * What changed in a watched element between the wait's first look and this one: the names of
 * its changed fields, or `removed`, `hidden` or `shown` (CHANGE_GONE); none for a look that
 * could not tell.
 */
export function watchChanges(
  first: { line: ChangeLine; shown: boolean },
  now: LineReply | null,
): string[] {
  if (!now || "sensitive" in now) return [];
  if ("removed" in now) return ["removed"];
  if (first.shown !== now.shown) return [now.shown ? "shown" : "hidden"];
  return lineChanges(first.line, now.line);
}
