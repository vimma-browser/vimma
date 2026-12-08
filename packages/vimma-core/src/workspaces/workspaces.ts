/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The workspace model (spec m3-m4-core-models). Each workspace maps to a Firefox container
 * (`container` is opaque here), owns an ordered list of tab ids and a pane layout. The host applies
 * the result: shows the active workspace's tabs, hides the others, mirrors the layout.
 * Every operation is pure; a no-op returns the input state itself.
 */

import {
  closePane,
  createPanes,
  focusPane,
  isHidden,
  leaves,
  paneOfTab,
  setPaneTab,
  split,
} from "../panes/panes.ts";
import { removeSplitTab, splitsFromPanes } from "../panes/splits.ts";

import type { Panes } from "../panes/panes.ts";
import type { SplitDirection, SplitOptions } from "../panes/panes.ts";
import type { Leaf } from "../panes/panes.ts";
import type { NumberedSplit, Splits } from "../panes/splits.ts";
/**
 * `splits`, `shown` and `last` (docs/specs/multiple-splits.md decision 1, `Splits`) are the
 * workspace's splits once its host keeps several; without them, `panes` is the workspace's one
 * tree, read as splits by `splitsOf`. `panes` stays the view as before, which an older snapshot
 * reader understands (decision 15).
 */
export type WorkspaceState = {
  readonly id: string;
  readonly name: string;
  readonly container: string;
  readonly tabs: readonly string[];
  readonly activeTab: string | null;
  readonly panes: Panes | null;
  readonly splits?: readonly NumberedSplit[];
  readonly shown?: number | null;
  readonly last?: number | null;
};
/**
 * `next` mints workspace ids (`w<next>`). A workspace's index is its 1-based position.
 * `alternate`, when present, is the workspace that was active before `active` (Vim's alternate
 * buffer, `ctrl+^`): always another workspace of the list, never `active` itself.
 */
export type Workspaces = {
  readonly workspaces: readonly WorkspaceState[];
  readonly active: string;
  readonly next: number;
  readonly alternate?: string;
};
export type WorkspaceRef = { id: string } | { index: number } | { name: string };
/**
 * `id` is optional: the M3 host passes the global id from its definitions file so that ids agree
 * across windows; without one the model mints `w<next>`.
 */
export type WorkspaceDef = { name: string; container: string; id?: string };

/** Longest explicit workspace id, in UTF-16 code units (a `ws-<uuid>` is 39). */
export const MAX_WORKSPACE_ID = 128;

/**
 * A valid workspace id: a string of 1 to MAX_WORKSPACE_ID characters without whitespace or
 * control characters. Minted ids (`w<n>`) are valid ids.
 */
export function isWorkspaceId(id: unknown): id is string {
  return typeof id === "string" && id.length <= MAX_WORKSPACE_ID && /^[^\s\p{Cc}]+$/u.test(id);
}

export type WorkspaceErrorCode =
  | "unknown-workspace"
  | "duplicate-name"
  | "empty-name"
  | "duplicate-container"
  | "empty-container"
  | "unknown-tab"
  | "duplicate-tab"
  | "last-workspace"
  | "no-tab"
  | "bad-id"
  | "duplicate-id";

export class WorkspaceError extends Error {
  // `declare`, because a plain field declaration survives type erasure (ADR-027, decision 5).
  declare code: WorkspaceErrorCode;

  constructor(code: WorkspaceErrorCode, message: string) {
    super(message);
    this.name = "WorkspaceError";
    this.code = code;
  }
}

/**
 * @returns array position, or -1
 */
function indexOf(s: Workspaces, ref: WorkspaceRef): number {
  if ("id" in ref) return s.workspaces.findIndex((w) => w.id === ref.id);
  if ("name" in ref) return s.workspaces.findIndex((w) => w.name === ref.name);
  // Stryker disable next-line ConditionalExpression: an index below 1 gives a position below 0, which every caller reads as none
  return Number.isInteger(ref.index) && ref.index >= 1 && ref.index <= s.workspaces.length
    ? ref.index - 1
    : -1;
}

function mustIndex(s: Workspaces, ref: WorkspaceRef): number {
  const i = indexOf(s, ref);
  if (i < 0) throw new WorkspaceError("unknown-workspace", `no workspace ${JSON.stringify(ref)}`);
  return i;
}

function indexOfTab(s: Workspaces, tabId: string): number {
  const i = s.workspaces.findIndex((w) => w.tabs.includes(tabId));
  if (i < 0) throw new WorkspaceError("unknown-tab", `no tab "${tabId}"`);
  return i;
}

function activeIndex(s: Workspaces) {
  return s.workspaces.findIndex((w) => w.id === s.active);
}

function updateWs(w: WorkspaceState, changes: Partial<WorkspaceState>): WorkspaceState {
  const next = { ...w, ...changes };
  // Stryker disable next-line MethodExpression: every caller passes a fresh array or frozen tabs
  return Object.freeze({ ...next, tabs: Object.freeze(next.tabs.slice()) });
}

/**
 * A copy of `s` without its `alternate`.
 */
function withoutAlternate<T extends { alternate?: string }>(s: T): Omit<T, "alternate"> {
  const copy = { ...s };
  delete copy.alternate;
  return copy;
}

/**
 * A change of `active` remembers the workspace left (if it is still there) as the alternate; an
 * alternate that is gone or has become active is dropped.
 */
function updateState(
  s: Workspaces,
  changes: { workspaces?: readonly WorkspaceState[]; active?: string; next?: number },
): Workspaces {
  const next = withoutAlternate({ ...s, ...changes });
  const left = next.active !== s.active && next.workspaces.some((w) => w.id === s.active);
  const alternate = left ? s.active : s.alternate;
  const keep =
    // Stryker disable next-line ConditionalExpression: no workspace has an undefined id, so some() refuses it
    alternate !== undefined &&
    alternate !== next.active &&
    next.workspaces.some((w) => w.id === alternate);
  return Object.freeze({
    ...next,
    // Stryker disable next-line MethodExpression: every caller passes a fresh array or frozen ones
    workspaces: Object.freeze(next.workspaces.slice()),
    ...(keep ? { alternate } : {}),
  });
}

function replaceWs(
  s: Workspaces,
  i: number,
  w: WorkspaceState,
  extra: { active?: string } = {},
): Workspaces {
  const workspaces = s.workspaces.slice();
  workspaces[i] = w;
  return updateState(s, { workspaces, ...extra });
}

/**
 * @param self id of the workspace being renamed
 */
function checkName(s: Workspaces, name: string, self: string | null) {
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (!trimmed) throw new WorkspaceError("empty-name", "workspace name is empty");
  if (s.workspaces.some((w) => w.name === trimmed && w.id !== self)) {
    throw new WorkspaceError("duplicate-name", `workspace "${trimmed}" already exists`);
  }
  return trimmed;
}

function checkNewTab(s: Workspaces, tabId: string, except?: string) {
  if (tabId !== except && s.workspaces.some((w) => w.tabs.includes(tabId))) {
    throw new WorkspaceError("duplicate-tab", `tab "${tabId}" is already open`);
  }
}

/**
 * Makes `tabId` (already in `w.tabs`) the active tab: focus its pane, or show it in the focused one.
 * A hidden view is left as it is for a tab outside it: that tab shows alone over the view
 * (docs/specs/side-panel-unsplit.md decisions 21 and 24).
 */
function showTab(w: WorkspaceState, tabId: string): WorkspaceState {
  // The active tab is the focused pane's, or the one shown alone over a hidden view (the
  // snapshot reader and withPanes keep it so): nothing to change.
  if (w.activeTab === tabId) return w;
  const panes = w.panes!;
  const shownIn = paneOfTab(panes, tabId);
  let next = panes;
  if (shownIn) next = focusPane(panes, shownIn);
  else if (!isHidden(panes)) next = setPaneTab(panes, panes.focus, tabId);
  return updateWs(w, { panes: next, activeTab: tabId });
}

/**
 * Workspaces in `[workspaces]` order; the first is active.
 */
export function createWorkspaces(defs: WorkspaceDef[]): Workspaces {
  if (!defs.length) throw new WorkspaceError("last-workspace", "need at least one workspace");
  // Stryker disable next-line StringLiteral: the first addWorkspace below sets active
  let s: Workspaces = Object.freeze({ workspaces: Object.freeze([]), active: "", next: 1 });
  defs.forEach((d, i) => {
    s = addWorkspace(s, d, { activate: i === 0 });
  });
  return s;
}

export function activeWorkspace(s: Workspaces): WorkspaceState {
  return s.workspaces[activeIndex(s)]!;
}

export function findWorkspace(s: Workspaces, ref: WorkspaceRef): WorkspaceState | undefined {
  return s.workspaces[indexOf(s, ref)];
}

/**
 * A workspace's splits: its own list, or its one tree read as split 1 (`splitsFromPanes`).
 */
export function splitsOf(w: WorkspaceState): Splits {
  if (w.splits === undefined) return splitsFromPanes(w.panes);
  return Object.freeze({ splits: w.splits, shown: w.shown ?? null, last: w.last ?? null });
}

export function workspaceOfTab(s: Workspaces, tabId: string): WorkspaceState | undefined {
  return s.workspaces.find((w) => w.tabs.includes(tabId));
}

/**
 * Appends a workspace, with `def.id` when given (`bad-id`, `duplicate-id`); with `before`, the
 * id of a workspace, just ahead of that one (the agent workspace sorts last, vimma-mcp 9).
 */
export function addWorkspace(
  s: Workspaces,
  def: WorkspaceDef,
  { activate = true, before }: { activate?: boolean; before?: string } = {},
): Workspaces {
  const name = checkName(s, def.name, null);
  if (typeof def.container !== "string" || !def.container) {
    throw new WorkspaceError("empty-container", `workspace "${name}" needs a container`);
  }
  if (s.workspaces.some((w) => w.container === def.container)) {
    throw new WorkspaceError("duplicate-container", `container "${def.container}" is in use`);
  }
  let id = `w${s.next}`;
  let next = s.next + 1;
  if (def.id !== undefined) {
    if (!isWorkspaceId(def.id)) {
      throw new WorkspaceError("bad-id", `bad workspace id ${JSON.stringify(def.id)}`);
    }
    if (s.workspaces.some((w) => w.id === def.id)) {
      throw new WorkspaceError("duplicate-id", `workspace id "${def.id}" is in use`);
    }
    id = def.id;
    // Minted ids must never collide with an explicit one shaped like them (snapshot `next` rule).
    const minted = /^w(\d+)$/.exec(id);
    next = minted ? Math.max(s.next, Number(minted[1]) + 1) : s.next;
  }
  const w = updateWs(
    { id, name, container: def.container, tabs: [], activeTab: null, panes: null },
    {},
  );
  const workspaces = [...s.workspaces];
  // Stryker disable next-line ConditionalExpression: no workspace has an undefined id, so findIndex() gives -1 too
  const at = before === undefined ? -1 : workspaces.findIndex((x) => x.id === before);
  workspaces.splice(at < 0 ? workspaces.length : at, 0, w);
  return updateState(s, {
    workspaces,
    active: activate ? id : s.active,
    next,
  });
}

export function renameWorkspace(s: Workspaces, ref: WorkspaceRef, name: string): Workspaces {
  const i = mustIndex(s, ref);
  const w = s.workspaces[i]!;
  const trimmed = checkName(s, name, w.id);
  return trimmed === w.name ? s : replaceWs(s, i, updateWs(w, { name: trimmed }));
}

/**
 * Gives a workspace another container (its own was deleted outside Vimma and replaced); its
 * tabs, selection and panes stay. `duplicate-container`, `empty-container`.
 */
export function setWorkspaceContainer(
  s: Workspaces,
  ref: WorkspaceRef,
  container: string,
): Workspaces {
  const i = mustIndex(s, ref);
  const w = s.workspaces[i]!;
  if (typeof container !== "string" || !container) {
    throw new WorkspaceError("empty-container", `workspace "${w.name}" needs a container`);
  }
  if (container === w.container) return s;
  if (s.workspaces.some((o) => o.container === container)) {
    throw new WorkspaceError("duplicate-container", `container "${container}" is in use`);
  }
  return replaceWs(s, i, updateWs(w, { container }));
}

/**
 * What the user typed as a workspace (`:workspace 2`, `:wsmove 2`): a workspace of exactly that
 * name first (config.toml accepts names of digits), else digits are a place in workspace order,
 * else a name. Without a model, digits are a place.
 */
export function workspaceRefFor(s: Workspaces | null | undefined, text: string): WorkspaceRef {
  if (s?.workspaces.some((w) => w.name === text)) return { name: text };
  return /^\d+$/.test(text) ? { index: Number(text) } : { name: text };
}

/**
 * Deletes a workspace; its tabs are returned for the host to close (Herdr `close_workspace`).
 * The previous workspace (the next, if it was first) becomes active if this one was.
 */
export function deleteWorkspace(
  s: Workspaces,
  ref: WorkspaceRef,
): { state: Workspaces; closedTabs: string[] } {
  const i = mustIndex(s, ref);
  if (s.workspaces.length === 1) {
    throw new WorkspaceError("last-workspace", "cannot delete the last workspace");
  }
  const w = s.workspaces[i]!;
  const workspaces = s.workspaces.filter((_, k) => k !== i);
  const active = s.active === w.id ? workspaces[Math.max(0, i - 1)]!.id : s.active;
  return { state: updateState(s, { workspaces, active }), closedTabs: w.tabs.slice() };
}

export function switchWorkspace(s: Workspaces, ref: WorkspaceRef): Workspaces {
  const w = s.workspaces[mustIndex(s, ref)]!;
  return w.id === s.active ? s : updateState(s, { active: w.id });
}

const NONE: ReadonlySet<string> = new Set();

/**
 * The alternate workspace: the one active before this one (Vim's `#`), or undefined. One in
 * `skip` (the agent workspace, docs/specs/vimma-mcp.md decision 9) is never the alternate of a
 * workspace outside it; from inside it, the alternate is where you came from.
 * @param skip workspace ids
 */
export function alternateWorkspace(
  s: Workspaces,
  skip: ReadonlySet<string> = NONE,
): WorkspaceState | undefined {
  // Stryker disable next-line ConditionalExpression: findWorkspace finds no undefined id either
  if (s.alternate === undefined) return undefined;
  if (skip.has(s.alternate) && !skip.has(s.active)) return undefined;
  return findWorkspace(s, { id: s.alternate });
}

/**
 * `ctrl+^` / `ctrl+b ^`: back to the alternate workspace, which makes the one left the
 * alternate, so a second press toggles back. Without an alternate, the input itself.
 * @param skip workspace ids (alternateWorkspace)
 */
export function lastWorkspace(s: Workspaces, skip: ReadonlySet<string> = NONE): Workspaces {
  const w = alternateWorkspace(s, skip);
  return w ? switchWorkspace(s, { id: w.id }) : s;
}

/**
 * After a switch (`prev` to `next`) out of a workspace in `skip`, the alternate is the one
 * before it, not the skipped one: the `ctrl+^` of another workspace never lands in the agent
 * workspace (vimma-mcp decision 9). Any other switch returns `next` itself.
 * @param skip workspace ids
 */
export function leaveSkipped(
  prev: Workspaces,
  next: Workspaces,
  skip: ReadonlySet<string>,
): Workspaces {
  // Stryker disable next-line ConditionalExpression: with the same active workspace the next two tests return next too
  if (next.active === prev.active || !skip.has(prev.active) || skip.has(next.active)) return next;
  if (next.alternate !== prev.active) return next;
  return setAlternate(next, prev.alternate);
}

/**
 * Sets the alternate workspace (a restore): `id` when it names a workspace other than the
 * active one, else none. The input itself when nothing changes.
 */
export function setAlternate(s: Workspaces, id: string | undefined): Workspaces {
  // Stryker disable next-line ConditionalExpression: no workspace has an undefined id, so some() refuses it
  const usable = id !== undefined && id !== s.active && s.workspaces.some((w) => w.id === id);
  const alternate = usable ? id : undefined;
  if (alternate === s.alternate) return s;
  const rest = withoutAlternate(s);
  return Object.freeze(alternate === undefined ? rest : { ...rest, alternate });
}

/**
 * The next workspace `step` away that is not in `skip`; none (only skipped ones besides the
 * active one): the input itself.
 */
function cycle(s: Workspaces, step: number, skip: ReadonlySet<string>) {
  const n = s.workspaces.length;
  const from = activeIndex(s);
  // Stryker disable next-line EqualityOperator: step n lands on the active one, which is the input
  for (let k = 1; k < n; k++) {
    const i = (((from + step * k) % n) + n) % n;
    const w = s.workspaces[i]!;
    if (!skip.has(w.id)) return switchWorkspace(s, { id: w.id });
  }
  return s;
}

/**
 * `ctrl+b )`; wraps around, past the workspaces in `skip` (vimma-mcp decision 9).
 * @param skip workspace ids
 */
export function nextWorkspace(s: Workspaces, skip: ReadonlySet<string> = NONE): Workspaces {
  return cycle(s, 1, skip);
}

/**
 * `ctrl+b (`; wraps around, past the workspaces in `skip`.
 * @param skip workspace ids
 */
export function previousWorkspace(s: Workspaces, skip: ReadonlySet<string> = NONE): Workspaces {
  return cycle(s, -1, skip);
}

/**
 * Opens a tab into a workspace (default: the active one), after `after` or at the end. `activate`
 * makes it that workspace's active tab, shown in its focused pane; it never switches workspace.
 * The first tab of an empty workspace is always active.
 */
export function openTab(
  s: Workspaces,
  tabId: string,
  {
    workspace,
    after,
    activate = true,
  }: { workspace?: WorkspaceRef; after?: string; activate?: boolean } = {},
): Workspaces {
  checkNewTab(s, tabId);
  const i = workspace ? mustIndex(s, workspace) : activeIndex(s);
  const w = s.workspaces[i]!;
  const tabs = w.tabs.slice();
  if (after === undefined) tabs.push(tabId);
  else {
    const k = tabs.indexOf(after);
    if (k < 0) throw new WorkspaceError("unknown-tab", `no tab "${after}" in "${w.name}"`);
    tabs.splice(k + 1, 0, tabId);
  }
  let next = updateWs(w, { tabs });
  if (!w.panes) next = updateWs(next, { panes: createPanes(tabId), activeTab: tabId });
  else if (activate) next = showTab(next, tabId);
  return replaceWs(s, i, next);
}

/**
 * Closes a tab. The active tab passes to its right neighbour, else its left (Firefox). A pane that
 * showed the tab shows the new active tab (focused pane) or a hidden tab, else it is closed.
 */
export function closeTab(s: Workspaces, tabId: string): Workspaces {
  const i = indexOfTab(s, tabId);
  const w = s.workspaces[i]!;
  const at = w.tabs.indexOf(tabId);
  const tabs = w.tabs.filter((t) => t !== tabId);
  // A split never names a closed tab (docs/specs/multiple-splits.md decision 2).
  const kept = w.splits === undefined ? {} : removeSplitTab(splitsOf(w), tabId);
  if (!tabs.length) {
    return replaceWs(s, i, updateWs(w, { ...kept, tabs, activeTab: null, panes: null }));
  }
  let panes = w.panes!;
  let activeTab = w.activeTab!;
  const pane = paneOfTab(panes, tabId);
  if (activeTab === tabId) {
    activeTab = (tabs[at] ?? tabs[at - 1])!;
    const shownIn = paneOfTab(panes, activeTab);
    panes = shownIn
      ? focusPane(closePane(panes, panes.focus), shownIn)
      : setPaneTab(panes, panes.focus, activeTab);
  } else if (pane) {
    const shown = new Set(leaves(panes).map((l) => l.tab));
    const order = [...tabs.slice(at), ...tabs.slice(0, at).reverse()];
    const hidden = order.find((t) => !shown.has(t));
    panes = hidden ? setPaneTab(panes, pane, hidden) : closePane(panes, pane);
  }
  return replaceWs(s, i, updateWs(w, { ...kept, tabs, activeTab, panes }));
}

/**
 * Activates a tab anywhere: switches to its workspace, focuses its pane or shows it in the
 * focused one (goto picker, side panel, `prefix+1..9`).
 */
export function selectTab(s: Workspaces, tabId: string): Workspaces {
  const i = indexOfTab(s, tabId);
  const w = s.workspaces[i]!;
  const next = showTab(w, tabId);
  if (next === w && w.id === s.active) return s;
  return replaceWs(s, i, next, { active: w.id });
}

/**
 * Moves a tab to the end of another workspace, not activated. The host reopens the page in the
 * target container and passes the new tab's id (default: the same id). If the host's TabOpen
 * handler already registered the new tab in the target, it stays where it is and only the old
 * tab is removed, so the order of the two host events does not matter.
 */
export function moveTab(
  s: Workspaces,
  tabId: string,
  ref: WorkspaceRef,
  { newTabId = tabId }: { newTabId?: string } = {},
): Workspaces {
  const from = indexOfTab(s, tabId);
  const to = mustIndex(s, ref);
  if (from === to) return s;
  const target = s.workspaces[to]!;
  // Stryker disable next-line ConditionalExpression: a tab is in one workspace only, so the target never holds tabId
  if (newTabId !== tabId && target.tabs.includes(newTabId)) return closeTab(s, tabId);
  // Stryker disable next-line CallExpression: openTab makes the same check; this one fails early
  checkNewTab(s, newTabId, tabId);
  return openTab(closeTab(s, tabId), newTabId, { workspace: { id: target.id }, activate: false });
}

/**
 * `prefix+v` / `prefix+-`: opens `newTabId` after the active tab and splits the focused pane with
 * it. In an empty workspace the tab simply becomes its only pane. A refused split (`max` panes,
 * no space: `splitRefusal`) returns the input itself and registers no tab, so the host checks
 * `splitRefusal` before creating the tab.
 */
export function splitPane(
  s: Workspaces,
  direction: SplitDirection,
  newTabId: string,
  options: SplitOptions = {},
): Workspaces {
  const w = activeWorkspace(s);
  if (!w.panes) return openTab(s, newTabId);
  checkNewTab(s, newTabId);
  const panes = split(w.panes, w.panes.focus, direction, newTabId, options);
  if (panes === w.panes) return s;
  const tabs = w.tabs.slice();
  tabs.splice(tabs.indexOf(w.activeTab!) + 1, 0, newTabId);
  return replaceWs(s, activeIndex(s), updateWs(w, { tabs, panes, activeTab: newTabId }));
}

/**
 * Applies a pane operation to the active workspace's layout; the focused pane's tab becomes the
 * active tab.
 */
export function withPanes(s: Workspaces, fn: (panes: Panes) => Panes): Workspaces {
  const w = activeWorkspace(s);
  if (!w.panes) throw new WorkspaceError("no-tab", `workspace "${w.name}" has no tabs`);
  const panes = fn(w.panes);
  if (panes === w.panes) return s;
  const shown = leaves(panes);
  for (const l of shown) {
    if (!w.tabs.includes(l.tab)) {
      throw new WorkspaceError("unknown-tab", `pane shows "${l.tab}", not a tab of "${w.name}"`);
    }
  }
  const activeTab = paneTab(shown, panes.focus)!;
  return replaceWs(s, activeIndex(s), updateWs(w, { panes, activeTab }));
}

function paneTab(shown: Leaf[], pane: string) {
  // Stryker disable next-line OptionalChaining: the focused pane is always among the leaves
  return shown.find((l) => l.pane === pane)?.tab;
}
