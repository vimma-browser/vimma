/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Marks over a list of rows, each named by a key: `space` marks the highlighted row or unmarks
 * it, and `V` starts a range from that row to the highlight, which `V` or `space` marks
 * (docs/specs/m4-side-panel-multiselect.md). The side panel and the bookmarks panel both mark
 * through these, so the two cannot drift (docs/specs/bookmark-folder-open.md decision 5).
 */

/** The marks with `key` added, or taken away when it was marked. */
export function toggleMark(marked: readonly string[], key: string): string[] {
  return marked.includes(key) ? marked.filter((k) => k !== key) : [...marked, key];
}

/**
 * The first and last row of the open range, from the row keyed `anchor` to row `selected`
 * either way; null without a range, or when its anchor is no longer listed.
 */
export function rangeBounds(
  keys: readonly string[],
  anchor: string | null,
  selected: number,
): [number, number] | null {
  if (anchor === null) return null;
  const a = keys.indexOf(anchor);
  if (a < 0) return null;
  return [Math.min(a, selected), Math.max(a, selected)];
}

/** Whether row `i` is inside the open range. */
export function inMarkRange(
  keys: readonly string[],
  anchor: string | null,
  selected: number,
  i: number,
) {
  const b = rangeBounds(keys, anchor, selected);
  return !!b && i >= b[0] && i <= b[1];
}

/**
 * The marks with the open range's rows added, each once; `skip` leaves out a row that cannot be
 * marked (a pinned tab).
 */
export function withRangeMarked(
  keys: readonly string[],
  marked: readonly string[],
  anchor: string | null,
  selected: number,
  skip: (i: number) => boolean = () => false,
): string[] {
  const out = [...marked];
  const b = rangeBounds(keys, anchor, selected);
  if (!b) return out;
  for (let i = b[0]; i <= b[1]; i++) {
    const key = keys[i]!;
    if (!skip(i) && !out.includes(key)) out.push(key);
  }
  return out;
}
