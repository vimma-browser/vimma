/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The M4 reconcile planner (spec m3-m4-core-prep): compares one workspace's pane tree with a
 * plain description of Firefox's split group and returns the operations that make the group
 * match the tree. The host (`PaneView.reconcile`) only applies them, in the documented order.
 */

import { leaves } from "./panes.ts";
import type { Panes } from "./panes.ts";

/**
 * Firefox's side, as the host reads it. `members`: the tabs of the workspace's
 * `<tab-split-view-wrapper>` in DOM panel order (`[]` without one). `active`: tabs whose
 * `docShellIsActive` is true (only members, leaves and `hidden` tabs are looked at). `hidden`:
 * tabs whose panel carries the visual hiding of zoom (`-moz-subtree-hidden-only-visually`), so
 * the zoomed pane is the member that is not hidden. `strip`: the same tabs in tab-strip order,
 * the order of the wrapper's children (spec pane-order).
 */
export type SplitGroupState = {
  members: readonly string[];
  active: readonly string[];
  hidden: readonly string[];
  strip: readonly string[];
};
/** `before: null` moves the panel (or the tab) after the last member. */
export type MoveBefore = { tab: string; before: string | null };
/**
 * The host applies, in this order: membership (`leave` non-empty: `unsplitTabs()`, then
 * `addTabSplitView` of the remaining members followed by `join`, when they are at least two;
 * otherwise `join` non-empty: `addTabs(join)`, or `addTabSplitView(join)` with no wrapper), the
 * `order` moveBefore sequence (computed for that membership: remaining members in their order,
 * then `join`), the `strip` moveBefore sequence of the wrapper's tabs (computed for the block
 * after membership: a rebuild's tabs in the order it was given, else the remaining tabs in their
 * strip order, then `join`, which `addTabs` appends), `showVisually` / `hideVisually`, then
 * `activate` / `deactivate` (docShellIsActive). Every list is empty when Firefox already matches
 * the tree.
 */
export type SplitPlan = {
  join: string[];
  leave: string[];
  order: MoveBefore[];
  strip: MoveBefore[];
  activate: string[];
  deactivate: string[];
  hideVisually: string[];
  showVisually: string[];
};

export type PlanErrorCode = "cross-workspace" | "bad-state" | "unknown-workspace";

export class PlanError extends Error {
  // `declare`, because a plain field declaration survives type erasure (ADR-027, decision 5).
  declare code: PlanErrorCode;

  constructor(code: PlanErrorCode, message: string) {
    super(message);
    this.name = "PlanError";
    this.code = code;
  }
}

function checkUnique(list: readonly string[], what: string): void {
  if (new Set(list).size !== list.length) {
    throw new PlanError("bad-state", `${what} lists a tab twice: ${JSON.stringify(list)}`);
  }
}

/** Positions (in `seq`) of a longest increasing subsequence of `seq`. */
function longestIncreasing(seq: number[]): Set<number> {
  // A seeded first entry is overwritten by the first element, and an empty seq keeps nothing
  // from `from` either way; seq holds distinct ranks, so < and <= find the same run.
  // Stryker disable next-line ArrayDeclaration: see above
  // tails[k]: index in seq of the smallest tail of an increasing run of k + 1
  const tails: number[] = [];
  // Stryker disable next-line ArrayDeclaration: see above
  // prev[i]: the index before i in its run, or -1
  const prev: number[] = [];
  seq.forEach((v, i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      // Stryker disable next-line EqualityOperator: see above
      if (seq[tails[mid]!]! < v) lo = mid + 1;
      else hi = mid;
    }
    // Stryker disable next-line ConditionalExpression,EqualityOperator: tails[-1] is undefined,
    // which ends the walk below as -1 does.
    prev[i] = lo > 0 ? tails[lo - 1]! : -1;
    tails[lo] = i;
  });
  const keep = new Set<number>();
  for (
    // Stryker disable next-line UnaryOperator: see above
    let i = tails.length ? tails.at(-1)! : -1;
    i >= 0;
    i = prev[i]!
  ) {
    keep.add(i);
  }
  return keep;
}

/**
 * The fewest moveBefore steps that turn `from` into `to` (same tabs): every tab outside a longest
 * run already in order moves, right to left, before its successor in `to`.
 */
function moves(from: readonly string[], to: readonly string[]): MoveBefore[] {
  const rank = new Map(to.map((t, i) => [t, i]));
  const seq = from.map((t) => rank.get(t)!);
  const kept = new Set([...longestIncreasing(seq)].map((i) => from[i]));
  const out: MoveBefore[] = [];
  for (let i = to.length - 1; i >= 0; i--) {
    const tab = to[i]!;
    if (!kept.has(tab)) out.push({ tab, before: to[i + 1] ?? null });
  }
  return out;
}

/**
 * Plans the reconcile of one workspace's split group. Afterwards the wrapper's members are the
 * tree's leaves in reading order (no wrapper for fewer than two), zoomed-away panes are hidden
 * visually and inactive, every other leaf is active, and tabs that left are inactive.
 * Decision 14 (one split = one workspace): a member of another workspace simply leaves, and a
 * tree showing a tab outside `workspace.tabs` throws `PlanError("cross-workspace")`.
 */
export function planSplit(
  workspace: { readonly tabs: readonly string[]; readonly panes: Panes | null },
  current: SplitGroupState,
): SplitPlan {
  checkUnique(current.members, "members");
  checkUnique(current.strip, "strip");
  const shown = workspace.panes ? leaves(workspace.panes) : [];
  const tabs = shown.map((l) => l.tab);
  const own = new Set(workspace.tabs);
  const stray = tabs.filter((t) => !own.has(t));
  if (stray.length) {
    throw new PlanError(
      "cross-workspace",
      `panes show tabs of another workspace: ${stray.join(", ")}`,
    );
  }
  const target = tabs.length >= 2 ? tabs : [];
  const zoom = workspace.panes?.zoom;
  // Stryker disable next-line ConditionalExpression,LogicalOperator: without a target, hidden
  // below filters an empty list, and a null zoom finds no pane, so either test only saves work.
  const zoomTab = target.length && zoom ? shown.find((l) => l.pane === zoom)?.tab : undefined;
  // Stryker disable next-line ArrayDeclaration: no tab id is the mutant's text
  const hidden = new Set(zoomTab ? target.filter((t) => t !== zoomTab) : []);
  const live = tabs.filter((t) => !hidden.has(t));

  const inTarget = new Set(target);
  const isMember = new Set(current.members);
  const leave = current.members.filter((t) => !inTarget.has(t));
  const join = target.filter((t) => !isMember.has(t));
  // The members that stay, then those that join: the target's tabs, so never just one.
  const after = [...current.members.filter((t) => inTarget.has(t)), ...join];
  // The block after membership (spec pane-order): a rebuild lays its tabs out as `after`; addTabs
  // appends to the block as it stands. A member the strip does not list is taken as last.
  const listed = new Set(current.strip);
  const stays = [
    ...current.strip.filter((t) => isMember.has(t) && inTarget.has(t)),
    ...current.members.filter((t) => inTarget.has(t) && !listed.has(t)),
  ];
  const block = leave.length ? after : [...stays, ...join];

  const isActive = new Set(current.active);
  const isLive = new Set(live);
  const managed = new Set([...current.members, ...tabs, ...current.hidden]);
  const wasHidden = new Set(current.hidden);
  return {
    join,
    leave,
    order: moves(after, target),
    strip: moves(block, target),
    activate: live.filter((t) => !isActive.has(t)),
    deactivate: [...managed].filter((t) => isActive.has(t) && !isLive.has(t)),
    hideVisually: target.filter((t) => hidden.has(t) && !wasHidden.has(t)),
    showVisually: [...wasHidden].filter((t) => !hidden.has(t)),
  };
}
