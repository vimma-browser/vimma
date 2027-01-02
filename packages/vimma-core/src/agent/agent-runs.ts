/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Nameless elements in an agent's element list (docs/specs/m1-hints.md, "Follow-up: parts of a
 * listening container"; issue #2681): the parts of a board, a grid or a chart that a page draws
 * with no text, title or label. Each is described by what the page gives, its element name or
 * role, its place among the alike nameless elements of its frame (its run) and its size, so that
 * an agent can tell them apart without coordinates; a run is listed up to NAMELESS_RUN_MAX.
 * Imports only the reading order, so a content process can use it.
 */

import { orderTargets } from "../page/hints.ts";

/**
 * The most elements of one run an unfiltered list gives: more than a full-size keyboard's keys,
 * well under the list's 200, so that a large grid leaves room for the page's other controls.
 */
export const NAMELESS_RUN_MAX = 120;

type Box = { x: number; y: number; width: number; height: number };
/** A nameless element's run (`key`) and where it is; null for an element with a name. */
export type RunEntry = { key: string; rect: Box } | null;
/** An element's place in its run, from 1, and how many the run holds. */
export type RunPlace = { n: number; of: number };

/**
 * Each entry's place in its run, in reading order (rows top to bottom, each left to right, as
 * the labels are given); null for a null entry.
 */
export function placeInRuns(entries: readonly RunEntry[]): (RunPlace | null)[] {
  const runs = new Map<string, { i: number; rect: Box }[]>();
  entries.forEach((e, i) => {
    if (!e) return;
    let run = runs.get(e.key);
    if (!run) runs.set(e.key, (run = []));
    run.push({ i, rect: e.rect });
  });
  const out: (RunPlace | null)[] = entries.map(() => null);
  for (const run of runs.values()) {
    orderTargets(run).forEach(({ i }, n) => {
      out[i] = { n: n + 1, of: run.length };
    });
  }
  return out;
}

/**
 * A nameless element's caption: what it is, its place when its run holds others, and its size
 * in whole CSS pixels, such as `rect 3 of 68, 54×54 px`.
 */
export function namelessCaption(
  what: string,
  place: RunPlace | null,
  size: { width: number; height: number },
): string {
  const where = place && place.of > 1 ? ` ${place.n} of ${place.of}` : "";
  return `${what}${where}, ${Math.round(size.width)}×${Math.round(size.height)} px`;
}
