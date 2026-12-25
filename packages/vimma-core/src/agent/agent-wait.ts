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
