/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The side panel (docs/specs/m3-workspaces.md, sub-spec 6): what it lists and what its keys do,
 * as pure functions over the workspace model. The host renders it (ui/side-panel.mts).
 */
import { activeWorkspace, nextWorkspace, previousWorkspace } from "../workspaces/workspaces.ts";
import { displayLabel } from "../workspaces/tablabels.ts";

import type { TabName } from "../workspaces/tablabels.ts";
import { splitLabel } from "../panes/splits.ts";

import type { Workspaces } from "../workspaces/workspaces.ts";

/**
 * What the host knows of a tab; undefined for one it no longer has.
 * `temporary`: its temporary container's number in the window
 * (docs/specs/temporary-containers.md decision 16), absent or null for every other tab.
 * `color`: the colour its address takes from config.toml (docs/specs/tab-colors.md), absent or
 * null without one; `name`: the name its address takes from a `[[tab_rules]]` rule, put around
 * its title by displayLabel.
 */
export type PanelTabInfo = {
  title?: string;
  url?: string;
  label?: string | null;
  foreign?: boolean;
  playing?: boolean;
  pinned?: boolean;
  asleep?: boolean;
  temporary?: number | null;
  color?: string | null;
  name?: TabName | null;
};
/**
 * `split`: the number of the split showing the tab, null in none (docs/specs/multiple-splits.md
 * decision 10). `asleep`: the tab has no loaded page (docs/specs/tab-sleep.md, behaviour 14).
 * `temporary`: its temporary container's number, `tmp1` (temporary-containers decision 16); only
 * on a temporary tab's row. `color`: its tab colour's name (docs/specs/tab-colors.md, behaviour
 * 6); only on a coloured tab's row.
 */
export type PanelRow = {
  readonly tabId: string;
  readonly number: number;
  readonly display: string;
  readonly host: string;
  readonly active: boolean;
  readonly foreign: boolean;
  readonly playing: boolean;
  readonly pinned: boolean;
  readonly asleep: boolean;
  readonly split: number | null;
  readonly temporary?: number;
  readonly color?: string;
};
/** One split of the workspace as the panel shows it: its number and its tabs. */
export type PanelSplit = { readonly number: number; readonly tabs: readonly string[] };
/**
 * `previous` / `next`: the workspaces ctrl+b ( / ctrl+b ) go to, null with one workspace.
 * `marked`: the marked rows' tabs, in row order; `anchor`: the tab an open `V` range started on,
 * else null (docs/specs/m4-side-panel-multiselect.md).
 * `panes`: the split's tabs in row order, [] without a split; they start marked, and `Enter` applies
 * a change to them; `paneFocus`: the focused pane's tab (docs/specs/side-panel-unsplit.md).
 * `workspace.private`: the private workspace (docs/specs/private-workspace.md decision 6), whose
 * neighbours are the host's (the first and last normal workspaces), not the model's.
 * `splits` / `shownSplit`: every split of the workspace and the shown one's number, null on a
 * lone tab; [] while the host keeps one split (docs/specs/multiple-splits.md behaviour 6).
 */
export type PanelState = {
  readonly workspace: {
    id: string;
    name: string;
    index: number;
    color?: string;
    private?: boolean;
  };
  readonly previous: string | null;
  readonly next: string | null;
  readonly rows: readonly PanelRow[];
  readonly selected: number;
  readonly marked: readonly string[];
  readonly anchor: string | null;
  readonly panes: readonly string[];
  readonly paneFocus: string | null;
  readonly hidden: boolean;
  readonly splits: readonly PanelSplit[];
  readonly shownSplit: number | null;
};
/**
 * `closeTab`: close that tab and keep the panel open (`x`, docs/specs/key-handling-batch.md).
 * `together`: show `ids` (row order) as the workspace's panes, focus on `focus`
 * (docs/specs/m4-side-panel-multiselect.md).
 * `move`: ask which workspace gets that tab (`m`, m3-workspaces "Settled: moving a background
 * tab from the side panel").
 * `alone`: end the workspace's split and show `id` alone (docs/specs/side-panel-unsplit.md).
 * `sleep`: put those tabs to sleep, each named by its row number (`z`, docs/specs/tab-sleep.md
 * Behaviour 12); the panel stays open.
 * `together` with `alone`: make `ids` the view, then show the `alone` tab by itself with the view
 * kept hidden (side-panel-unsplit decision 25).
 */
export type PanelEffect =
  | { type: "select"; id: string }
  | { type: "close" }
  | { type: "refuse"; text: string }
  | { type: "closeTab"; id: string }
  | { type: "together"; ids: string[]; focus: string; alone?: string }
  | { type: "alone"; id: string }
  | { type: "move"; id: string }
  | { type: "sleep"; tabs: { id: string; number: number }[] };

/*
 * Marks over a list of rows, each named by a key: `space` marks the highlighted row or unmarks
 * it, and `V` starts a range from that row to the highlight, which `V` or `space` marks. The
 * side panel and the bookmarks panel both mark through these, so the two cannot drift
 * (docs/specs/bookmark-folder-open.md decision 5). They live here rather than in a module of
 * their own, because the side panel loads before the first paint and a new module would load
 * with it (docs/specs/startup-lazy-modules.md).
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
  // Stryker disable next-line ArrowFunction: undefined skips no row, as false does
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

/**
 * `color`: the workspace's colour name. `private` and `neighbours` (`[previous, next]`): the
 * private workspace, whose ctrl+b ( / ctrl+b ) targets the host knows (private-workspace).
 * `panes` / `paneFocus`: the active workspace's split, its tabs and its focused pane's tab
 * (side-panel-unsplit); none or [] without a split. `paneHidden`: the split is a hidden view.
 * `skip`: workspace ids the cycle passes over (the agent workspace, docs/specs/vimma-mcp.md
 * decision 9), so the header never names one as a neighbour.
 * `splits` / `shownSplit`: the workspace's splits when the host keeps several
 * (docs/specs/multiple-splits.md); `panes` is then the shown split's, none on a lone tab.
 */
export type PanelOptions = {
  color?: string;
  private?: boolean;
  neighbours?: readonly [string | null, string | null];
  skip?: ReadonlySet<string>;
  panes?: readonly string[];
  paneFocus?: string | null;
  paneHidden?: boolean;
  splits?: readonly PanelSplit[];
  shownSplit?: number | null;
};
/** What a panel key leaves: the panel, and what the host does (null: nothing). */
type PanelStep = { state: PanelState; effect: PanelEffect | null };
/** One panel action; `shown` is panel.close_active_tab's tab, null when no row lists it. */
type PanelAction = {
  id: string;
  arg?: number;
  count?: number;
  page?: number;
  shown?: string | null;
};

/** What `x` says on a pinned tab. */
export const PINNED_TEXT = "pinned tab: unpin it to close it";
/** What `m` says on a pinned tab. */
export const PINNED_MOVE_TEXT = "pinned tab: unpin it to move it";
/** What `space` says on a pinned tab. */
export const PINNED_MARK_TEXT = "pinned tab: unpin it to show it in a split";

/**
 * The host of a URL, or the URL itself when it has none (about:, data:).
 */
function hostOf(url: string) {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/**
 * The panel for the model's active workspace: its tabs in the model's order (the host passes
 * them in window order), the highlight on `selectedId` when listed, else on the active tab.
 */
export function openPanel(
  model: Workspaces,
  info: (tabId: string) => PanelTabInfo | undefined,
  {
    color,
    selectedId = null,
    // Stryker disable next-line ArrayDeclaration: the split keeps listed tabs only
    panes = [],
    paneFocus = null,
    paneHidden = false,
    splits = [],
    shownSplit = null,
    skip,
    ...where
  }: PanelOptions & { selectedId?: string | null } = {},
): PanelState {
  const w = activeWorkspace(model);
  const at = model.workspaces.indexOf(w);
  // The ctrl+b ( / ctrl+b ) targets, as the cycle finds them: none when it stays put.
  const neighbour = (step: number) => {
    if (where.neighbours) return where.neighbours[step < 0 ? 0 : 1];
    const to = (step < 0 ? previousWorkspace : nextWorkspace)(model, skip);
    return to.active === model.active ? null : activeWorkspace(to).name;
  };
  const splitOf = new Map<string, number>();
  for (const x of splits) for (const t of x.tabs) splitOf.set(t, x.number);
  const rows = w.tabs.map((tabId, i) => {
    const t = info(tabId) ?? {};
    return Object.freeze({
      tabId,
      number: i + 1,
      display: displayLabel(t),
      host: t.url ? hostOf(t.url) : "",
      active: tabId === w.activeTab,
      foreign: !!t.foreign,
      playing: !!t.playing,
      pinned: !!t.pinned,
      asleep: !!t.asleep,
      split: splitOf.get(tabId) ?? null,
      ...(t.temporary ? { temporary: t.temporary } : {}),
      ...(t.color ? { color: t.color } : {}),
    });
  });
  const find = (id: string | null) => rows.findIndex((r) => r.tabId === id);
  const selected = find(selectedId) >= 0 ? find(selectedId) : Math.max(0, find(w.activeTab));
  const wanted = new Set(panes);
  const split = Object.freeze(rows.filter((r) => wanted.has(r.tabId)).map((r) => r.tabId));
  return Object.freeze({
    workspace: Object.freeze({
      id: w.id,
      name: w.name,
      index: at + 1,
      ...(color ? { color } : {}),
      ...(where.private ? { private: true } : {}),
    }),
    previous: neighbour(-1),
    next: neighbour(1),
    rows: Object.freeze(rows),
    selected,
    marked: split,
    anchor: null,
    panes: split,
    paneFocus: paneFocus && split.includes(paneFocus) ? paneFocus : null,
    hidden: paneHidden && split.length > 1,
    splits: Object.freeze(
      splits.map((x) => Object.freeze({ number: x.number, tabs: Object.freeze([...x.tabs]) })),
    ),
    shownSplit: splits.some((x) => x.number === shownSplit) ? shownSplit : null,
  });
}

/**
 * The end of a row's accessible name that says its split (docs/specs/multiple-splits.md decision
 * 10), so a screen reader hears what the stripe's colour shows; "" for a tab in no split.
 */
export function rowSplitName(row: PanelRow) {
  return row.split === null ? "" : `, split ${row.split}`;
}

/**
 * The panel again after the model changed (a tab opened or closed, ctrl+b )): the highlight stays
 * on its tab while that is listed in the same workspace, and so do the marks and an open range
 * (in the new row order); another workspace starts without them. Marks still equal to the split
 * follow the split as it is now; changed ones are kept (side-panel-unsplit decision 6).
 */
export function refreshPanel(
  state: PanelState,
  model: Workspaces,
  info: (tabId: string) => PanelTabInfo | undefined,
  options: PanelOptions = {},
): PanelState {
  const same = activeWorkspace(model).id === state.workspace.id;
  const selectedId = same ? (state.rows[state.selected]?.tabId ?? null) : null;
  const next = openPanel(model, info, { ...options, selectedId });
  if (!same) return next;
  const listed = new Set(next.rows.map((r) => r.tabId));
  // A row's id is its browser's panel, which a discard takes away (docs/specs/tab-sleep.md
  // decision 23): the highlighted tab gone, and in its place a row new to the list, asleep now,
  // awake before and with the same name, is that tab under its new id, so the highlight stays
  // on it rather than going back to the active tab.
  const was = state.rows[state.selected];
  const now = next.rows[state.selected];
  const before = new Set(state.rows.map((r) => r.tabId));
  const renamed =
    selectedId !== null &&
    !listed.has(selectedId) &&
    next.rows.length === state.rows.length &&
    !!was &&
    !!now &&
    !before.has(now.tabId) &&
    now.asleep &&
    !was.asleep &&
    now.display === was.display;
  return Object.freeze({
    ...next,
    ...(renamed ? { selected: state.selected } : {}),
    marked: changed(state) ? inRowOrder(next, new Set(state.marked)) : next.marked,
    anchor: state.anchor && listed.has(state.anchor) ? state.anchor : null,
  });
}

/**
 * The listed tabs of `ids`, in row order.
 */
function inRowOrder(state: PanelState, ids: ReadonlySet<string>): readonly string[] {
  return Object.freeze(state.rows.filter((r) => ids.has(r.tabId)).map((r) => r.tabId));
}

/**
 * Whether the marks differ from the split's panes (side-panel-unsplit); with no split, whether
 * anything is marked.
 */
export function changed(state: PanelState) {
  if (state.marked.length !== state.panes.length) return true;
  const panes = new Set(state.panes);
  return state.marked.some((id) => !panes.has(id));
}

/**
 * Row `i`'s gutter: `●` marked, `○` a pane that leaves the split on `Enter`, `│` in an open
 * range, else blank (side-panel-unsplit decision 16).
 */
export function gutterOf(state: PanelState, i: number) {
  const id = state.rows[i]?.tabId;
  if (id === undefined) return "";
  if (state.marked.includes(id)) return "●";
  if (state.panes.includes(id)) return "○";
  return inRange(state, i) ? "│" : "";
}

/**
 * Whether row `i` is inside the open `V` range (anchor to highlight, either way).
 */
export function inRange(state: PanelState, i: number) {
  if (state.anchor === null) return false;
  return inMarkRange(
    state.rows.map((r) => r.tabId),
    state.anchor,
    state.selected,
    i,
  );
}

/**
 * The marked rows, in row order.
 */
export function markedRows(state: PanelState): PanelRow[] {
  const marked = new Set(state.marked);
  return state.rows.filter((r) => marked.has(r.tabId));
}

/**
 * The header's count: "2 marked", "range: 3", "range: 3 · 2 marked", or "" with neither. With a
 * split: "split: 3 panes" while the marks match it, "split: 3 → 2" after a change, and
 * "(unsplit)" when Enter would end it (side-panel-unsplit decision 16). With several splits
 * (docs/specs/multiple-splits.md behaviour 6) the shown one goes by its label and the count
 * follows ("S2: 3 panes · 3 splits"); on a lone tab "3 splits (none shown)", or with one split
 * "split: 3 panes (hidden)" as before.
 */
export function markSummary(state: PanelState) {
  const range = state.rows.filter((_, i) => inRange(state, i)).length;
  const n = state.panes.length;
  const m = state.marked.length;
  const k = state.splits.length;
  const name = k > 1 && state.shownSplit !== null ? `${splitLabel(state.shownSplit)}:` : "split:";
  const split = changed(state)
    ? `${name} ${n} → ${m}${m < 2 ? " (unsplit)" : ""}`
    : `${name} ${n} panes${state.hidden ? " (hidden)" : ""}`;
  let count: string[] = [];
  if (k > 1) count = [n ? `${k} splits` : `${k} splits (none shown)`];
  else if (k === 1 && !n) {
    count = [`split: ${state.splits[0]!.tabs.length} panes (hidden)`];
  }
  const parts = [
    ...(range ? [`range: ${range}`] : []),
    ...(n ? [split] : m ? [`${m} marked`] : []),
    ...count,
  ];
  return parts.join(" · ");
}

/**
 * Ends an open range, marking its rows (pinned ones skipped) on top of the marks.
 */
function markRange(state: PanelState): PanelState {
  const keys = state.rows.map((r) => r.tabId);
  // Stryker disable next-line OptionalChaining: i spans the anchor's row to the highlighted one
  const pinned = (i: number) => !!state.rows[i]?.pinned;
  const ids = new Set(withRangeMarked(keys, state.marked, state.anchor, state.selected, pinned));
  return Object.freeze({ ...state, marked: inRowOrder(state, ids), anchor: null });
}

/**
 * Enter with changed marks (after a range is marked): the marks are applied, then Enter goes to
 * the highlighted row (side-panel-unsplit decision 25). Without a split one mark goes to its tab.
 * With a split, one mark or none ends it: the highlighted row's tab shows alone when it was a
 * pane just unmarked or nothing is marked, else the marked one. Two or more are the view: the
 * highlighted row's pane has focus when it is marked; a pane just unmarked under the highlight
 * shows alone over the view, now hidden ("space on C, Enter on C"); any other row leaves the view
 * shown, focus on the kept focused pane, else the first marked (decision 17).
 */
function openMarked(state: PanelState): PanelStep {
  const ids = [...state.marked];
  // Stryker disable next-line OptionalChaining: changed marks mean rows, the highlight on one
  const here = state.rows[state.selected]?.tabId;
  const removed = !!here && state.panes.includes(here) && !ids.includes(here);
  if (ids.length < 2 && state.panes.length) {
    const id = removed || !ids.length ? here : ids[0];
    return { state, effect: id ? { type: "alone", id } : null };
  }
  if (ids.length === 1) return { state, effect: { type: "select", id: ids[0]! } };
  const kept = state.paneFocus && ids.includes(state.paneFocus) ? state.paneFocus : null;
  const focus = here && ids.includes(here) ? here : (kept ?? ids[0]!);
  const effect: PanelEffect = { type: "together", ids, focus };
  return { state, effect: removed && here ? { ...effect, alone: here } : effect };
}

/**
 * `[panel] numbers` (docs/specs/side-panel-counts.md decision 6): the tab's number, the
 * distance from the highlight (Vim's `relativenumber`), or both (`number` and
 * `relativenumber`: the highlighted row shows its own number).
 */
export type PanelNumbers = "absolute" | "relative" | "hybrid";
/** `[panel] numbers` values. */
export const PANEL_NUMBERS = Object.freeze<PanelNumbers[]>(["absolute", "relative", "hybrid"]);

/**
 * The number row `i` shows with the highlight on row `selected`.
 */
export function rowNumber(numbers: PanelNumbers, i: number, selected: number) {
  if (numbers === "absolute" || (numbers === "hybrid" && i === selected)) return i + 1;
  return Math.abs(i - selected);
}

/**
 * The row a move lands on (docs/specs/side-panel-counts.md): `j` / `k` with a count, `gg`, `G`,
 * `{N}G` and ctrl+d / ctrl+u, clamped to the rows, or null for an action that is not a move.
 * `page` is how many rows the panel shows, for ctrl+d / ctrl+u; a count there is the rows to
 * move, as Vim's count sets the `scroll` option. `nthLast`: `{N}G` goes to row N (the tabs
 * panel); the bookmarks panel has no stable numbers, so its `G` ignores a count.
 */
export function panelMove(
  action: { id: string; count?: number; page?: number },
  selected: number,
  length: number,
  { nthLast = true }: { nthLast?: boolean } = {},
): number | null {
  const last = Math.max(0, length - 1);
  const clamp = (i: number) => Math.max(0, Math.min(last, i));
  const half = action.count ?? Math.max(1, Math.floor((action.page ?? 2) / 2));
  switch (action.id) {
    case "panel.down":
      return clamp(selected + (action.count ?? 1));
    case "panel.up":
      return clamp(selected - (action.count ?? 1));
    case "panel.first":
      return 0;
    case "panel.last":
      return nthLast && action.count ? clamp(action.count - 1) : last;
    case "panel.half_down":
      return clamp(selected + half);
    case "panel.half_up":
      return clamp(selected - half);
    default:
      return null;
  }
}

/**
 * One panel action (defaults.ts `[modal.panel]`). A count moves (`4j`, `12G`) or picks the row
 * for Enter (`4 Enter`); the other keys act on the highlighted row once whatever the count, so
 * `3x` cannot close three tabs by accident (docs/specs/side-panel-counts.md decision 4).
 * `shown` is panel.close_active_tab's tab, the one the window shows.
 */
export function panelKey(state: PanelState, action: PanelAction): PanelStep {
  const last = state.rows.length - 1;
  const move = (selected: number) =>
    Object.freeze({ state: Object.freeze({ ...state, selected }), effect: null });
  const to = panelMove(action, state.selected, state.rows.length);
  if (to !== null) return move(to);
  const select = (row: PanelRow | undefined): PanelStep => ({
    state,
    effect: row ? { type: "select", id: row.tabId } : null,
  });
  switch (action.id) {
    case "panel.open": {
      if (action.count) return panelKey(state, { id: "panel.select", arg: action.count });
      const ready = state.anchor === null ? state : markRange(state);
      if (changed(ready)) return openMarked(ready);
      return { ...select(state.rows[state.selected]), state: ready };
    }
    case "panel.mark": {
      if (state.anchor !== null) return { state: markRange(state), effect: null };
      const row = state.rows[state.selected];
      if (!row) return { state, effect: null };
      if (row.pinned) return { state, effect: { type: "refuse", text: PINNED_MARK_TEXT } };
      const ids = new Set(toggleMark(state.marked, row.tabId));
      // The highlight stays on the row: the next mark may be above or below, so j / k choose.
      return { state: Object.freeze({ ...state, marked: inRowOrder(state, ids) }), effect: null };
    }
    case "panel.visual": {
      if (state.anchor !== null) return { state: markRange(state), effect: null };
      const row = state.rows[state.selected];
      if (!row) return { state, effect: null };
      return { state: Object.freeze({ ...state, anchor: row.tabId }), effect: null };
    }
    case "panel.select": {
      const n = action.arg ?? 0;
      const row = state.rows[n - 1];
      if (row) return select(row);
      return { state, effect: { type: "refuse", text: `no tab ${n} in ${state.workspace.name}` } };
    }
    // Esc: the range first, then the marks (back to the split's panes, side-panel-unsplit
    // decision 13), then the panel (Vim leaves visual mode first).
    case "panel.close":
      if (state.anchor !== null) {
        return { state: Object.freeze({ ...state, anchor: null }), effect: null };
      }
      if (changed(state)) {
        return { state: Object.freeze({ ...state, marked: state.panes }), effect: null };
      }
      return { state, effect: { type: "close" } };
    case "panel.close_tab": {
      // The highlight goes to the next row (the one before, at the end), so the refresh after
      // the tab closes keeps it there and the next `x` closes that one.
      const row = state.rows[state.selected];
      if (!row) return { state, effect: null };
      if (row.pinned) return { state, effect: { type: "refuse", text: PINNED_TEXT } };
      const next = state.selected < last ? state.selected + 1 : Math.max(0, state.selected - 1);
      return {
        state: Object.freeze({ ...state, selected: next }),
        effect: { type: "closeTab", id: row.tabId },
      };
    }
    // The tab the window shows, wherever the highlight is (docs/specs/close-active-tab.md
    // decision 2). A highlight on it moves as `x` moves it; elsewhere it stays on its own tab,
    // which the refresh after the close finds again. The host names the shown tab (`shown`),
    // since a pinned tab is in no workspace and the model's active tab is then another one;
    // `null` is a shown tab with no row, which only a pinned tab is.
    case "panel.close_active_tab": {
      if (action.shown === null) return { state, effect: { type: "refuse", text: PINNED_TEXT } };
      const at = state.rows.findIndex((r) =>
        action.shown === undefined ? r.active : r.tabId === action.shown,
      );
      const row = state.rows[at];
      if (!row) return { state, effect: null };
      if (row.pinned) return { state, effect: { type: "refuse", text: PINNED_TEXT } };
      const next =
        state.selected !== at ? state.selected : at < last ? at + 1 : Math.max(0, at - 1);
      return {
        state: Object.freeze({ ...state, selected: next }),
        effect: { type: "closeTab", id: row.tabId },
      };
    }
    // The highlighted row's tab, which need not be the selected one: a background tab moves
    // without being selected first. The panel closes for the picker that asks where.
    case "panel.move": {
      const row = state.rows[state.selected];
      if (!row) return { state, effect: null };
      if (row.pinned) return { state, effect: { type: "refuse", text: PINNED_MOVE_TEXT } };
      return { state, effect: { type: "move", id: row.tabId } };
    }
    // `z` (docs/specs/tab-sleep.md Behaviour 12): the marked tabs once the marks are the user's
    // (an open range included), else the highlighted row's. A split's panes start marked and
    // are on screen, so they alone are not a choice to sleep. The marks are spent, as Enter
    // spends them; the highlight stays, and the row turns muted in place.
    case "panel.sleep": {
      const ready = state.anchor === null ? state : markRange(state);
      const rows = changed(ready)
        ? markedRows(ready)
        : [state.rows[state.selected]].filter((r) => r !== undefined);
      if (!rows.length) return { state, effect: null };
      return {
        state: Object.freeze({ ...ready, marked: ready.panes, anchor: null }),
        effect: { type: "sleep", tabs: rows.map((r) => ({ id: r.tabId, number: r.number })) },
      };
    }
    default:
      return { state, effect: null };
  }
}
