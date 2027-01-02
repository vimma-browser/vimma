/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The status bar's load progress (docs/specs/statusbar-load-progress.md): the selected tab's
 * load estimate from Firefox's byte totals, and what `[statusbar] progress` shows of it.
 */

/** `[statusbar] progress` (behaviour 1). */
export const PROGRESS_SETTINGS = ["off", "line", "percent", "both"] as const;
export type ProgressSetting = (typeof PROGRESS_SETTINGS)[number];
export const PROGRESS_DEFAULT: ProgressSetting = "off";

/** The highest percentage shown (decision 8): `100%` beside a page still loading reads as done. */
export const PERCENT_CAP = 0.99;
/** The lowest (behaviour 3): `0%` beside a page that has started to arrive reads as stuck. */
export const PERCENT_FLOOR = 0.01;

/**
 * The estimate after a progress notification with Firefox's totals (decision 3): `cur / max`
 * when that is a valid fraction above the previous estimate, else the previous one. The maximum
 * is -1 while a request of unknown length runs, and it grows as subresources are found, so the
 * fraction can fall; the estimate only rises within a load (behaviour 6).
 */
export function nextEstimate(prev: number | null, cur: number, max: number): number | null {
  // A `cur` above 0 and at most `max` puts `max` above 0 too, so -1 and NaN fail here.
  if (!(cur > 0) || !(cur <= max)) return prev;
  const fraction = cur / max;
  return prev === null || fraction > prev ? fraction : prev;
}

/** What the bar draws: the line's width and the percentage's value (0..1), or null for none. */
export type ProgressView = { line: number | null; percent: number | null };

/**
 * What the setting shows for the selected tab (behaviours 2 to 5): nothing unless the tab loads
 * and has an estimate (decisions 4 and 7).
 */
export function progressView(
  setting: ProgressSetting,
  loading: boolean,
  estimate: number | null,
): ProgressView {
  if (!loading || estimate === null) return { line: null, percent: null };
  const line = setting === "line" || setting === "both" ? estimate : null;
  const percent =
    setting === "percent" || setting === "both"
      ? Math.min(Math.max(estimate, PERCENT_FLOOR), PERCENT_CAP)
      : null;
  return { line, percent };
}
