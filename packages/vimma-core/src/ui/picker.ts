/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The `prefix+g` goto picker (spec m2-core-logic), which is tab search (docs/specs/tab-search.md):
 * every tab of every workspace and window and the recently closed ones, fuzzy matching with
 * highlight ranges, and the picker's key handling as a pure state machine. The `prefix+w`
 * workspace picker (m3-workspaces 5) is the same machine over one item per workspace.
 */
import { AGENT_GLYPH } from "../agent/agent.ts";
import { DOWNLOAD_PICKER_KEYS, downloadSearchText } from "./downloads.ts";
import { API_LIST_KEYS } from "../api/api-list.ts";
import { deleteWordBackward } from "../text/strings.ts";
import { displayLabel } from "../workspaces/tablabels.ts";

import type { TabName } from "../workspaces/tablabels.ts";
import { PINNED_TEXT } from "./sidepanel.ts";
import { graphemes } from "../text/textwidth.ts";

import type { TabLabels } from "../workspaces/tablabels.ts";
import type { Workspaces } from "../workspaces/workspaces.ts";
import type { AddonItem } from "./addons.ts";
import type { CommandItem } from "./addon-commands.ts";
import type { PermissionItem, PermissionOp } from "./sitepermissions.ts";
import type { PopupItem } from "./popups.ts";
import type { DownloadItem } from "./downloads.ts";
import type { AllowanceItem } from "../agent/mcp-sites.ts";
import type { SplitItem } from "../panes/splits.ts";
import type { BookmarkItem } from "./bookmark-open.ts";
import type { ApiItem } from "../api/api-list.ts";

export type PickerItem = {
  tabId: string;
  workspaceId: string;
  workspaceName: string;
  /** 1-based */
  workspaceIndex: number;
  /** 1-based, within its workspace */
  tabIndex: number;
  title: string;
  url: string;
  /** the rename, when there is one */
  label: string | null;
  /** displayLabel(label, title, url, name) */
  display: string;
  /** the active workspace's active tab */
  active: boolean;
  /**
   * searchable marker words: playing, muted, pinned, agent, closed (docs/specs/tab-search.md,
   * decision 4)
   */
  markers?: string;
  /** another window's number (2..n); absent in this window */
  window?: number;
  /** a tab of the agent workspace (tab-search decision 6) */
  agent?: true;
  playing?: true;
  muted?: true;
  pinned?: true;
  /** recently closed (a tab, or a window with `closedWindow`) */
  closed?: true;
  closedWindow?: true;
  /** a closed window's tabs */
  tabCount?: number;
};
export type WorkspaceItem = {
  kind: "workspace";
  workspaceId: string;
  workspaceName: string;
  /** 1-based, the workspace order */
  workspaceIndex: number;
  tabCount: number;
  /** tabs adopted from a container no workspace owns */
  foreignCount: number;
  /** tabs in a temporary container (docs/specs/temporary-containers.md behaviour 4) */
  temporaryCount?: number;
  /** the name (`◇ agent` for the agent workspace) */
  display: string;
  /** the window's active workspace */
  active: boolean;
  /** the agent workspace (docs/specs/vimma-mcp.md, decision 9) */
  agent?: true;
};
/** A row of `:mcp log` (docs/specs/mcp-drive.md D14): read only, Enter and Esc close. */
export type LogItem = {
  kind: "log";
  logId: string;
  /** what was called (core agent-prompt.ts logCells) */
  display: string;
  time: string;
  outcome: string;
  /** never */
  active: boolean;
};
export type AnyItem =
  | PickerItem
  | WorkspaceItem
  | AddonItem
  | CommandItem
  | LogItem
  | PermissionItem
  | PopupItem
  | DownloadItem
  | SplitItem
  | BookmarkItem
  | ApiItem
  | AllowanceItem;
export type Field = "display" | "title" | "url" | "workspace" | "markers";
export type Range = [start: number, end: number];
export type FieldMatch = { tier: number; score: number; ranges: Range[] };
export type Match = {
  item: AnyItem;
  score: number;
  highlights: Partial<Record<Field, Range[]>>;
};
export type PickerState = {
  items: readonly AnyItem[];
  query: string;
  mode: "browse" | "search";
  matches: readonly Match[];
  /** index into matches */
  selected: number;
  /** tab search: always typing, Esc closes (tab-search decision 2) */
  typeFirst?: boolean;
  /** tab search's `[tabs] search_closed = "last"`: a query's closed matches after the open ones */
  closedLast?: boolean;
};
/**
 * `select`: Enter on an item (a tab, workspace or add-on id); `move`: `m` on a workspace, the
 * current tab to go there; `addon`: one of an add-on's keys (docs/specs/addon-manager.md);
 * `reopen`: Enter on a recently closed tab or window in tab search (docs/specs/tab-search.md);
 * `permission`: a key on a site permission row (docs/specs/site-permissions.md); `download`: a key
 * on a download row, Enter included, which the host reads with core downloadKey
 * (docs/specs/downloads.md); `api`: a key on a service file's row of `:api list`
 * (docs/specs/agent-apis.md decision 60); `allowance`: `d` on a row of `:mcp sites`, which ends
 * that allowance (docs/specs/agent-browser-parity.md behaviour 14); `closeTab`: `ctrl+x` on an open tab's row in tab search,
 * which stays open; `refuse`: what the host says instead (a pinned tab).
 */
export type PickerEffect =
  | null
  | { type: "select" | "move" | "reopen" | "closeTab"; id: string }
  | { type: "refuse"; text: string }
  | { type: "close" }
  | { type: "addon"; op: AddonOp; id: string }
  | { type: "permission"; op: PermissionOp; id: string }
  | { type: "download"; key: string; id: string }
  | { type: "api"; key: string; id: string }
  | { type: "allowance"; id: string };
/**
 * `commands`: `c`, the command picker with that add-on's commands only
 * (docs/specs/keyboard-logins.md behaviour 11).
 */
export type AddonOp = "options" | "toggle" | "remove" | "update" | "private" | "commands";

/** `:mcp sites`'s key that ends the selected row's allowance (agent-browser-parity 14). */
export const MCP_SITES_KEY = "d";

/** The add-on picker's own keys in browse mode. */
const ADDON_KEYS: Readonly<Record<string, AddonOp>> = Object.freeze({
  o: "options",
  x: "toggle",
  d: "remove",
  u: "update",
  "shift+p": "private",
  c: "commands",
});

/** The site permissions picker's own keys in browse mode; Enter steps to the next state. */
const PERMISSION_KEYS: Readonly<Record<string, PermissionOp>> = Object.freeze({
  a: "allow",
  b: "block",
  r: "reset",
});

/**
 * Match tiers; each owns a score band [tier·1000, tier·1000 + 999]. `folded` (diacritics
 * stripped) ranks below every exact-letter tier.
 */
export const TIER = Object.freeze({
  folded: 0,
  subsequence: 1,
  substring: 2,
  word: 3,
  prefix: 4,
  exact: 5,
});

const FIELD_WEIGHT: Record<Field, number> = {
  display: 300,
  title: 250,
  url: 150,
  workspace: 100,
  markers: 50,
};

/**
 * A text as grapheme clusters: `keys` compare exact letters (NFC, lower case per cluster),
 * `folded` compare without diacritics (NFD, marks dropped, lower case); `starts`/`ends` are the
 * clusters' UTF-16 offsets in the original text, for highlight ranges. `foldedKeys` are the
 * clusters that fold to something, at `foldedIdx`; `foldedText` joins them.
 */
export type Units = {
  clusters: string[];
  keys: string[];
  folded: string[];
  starts: number[];
  ends: number[];
  foldedIdx: number[];
  foldedKeys: string[];
  foldedText: string;
};

/**
 * Units by text, so a list's titles and URLs are segmented once rather than per key
 * (docs/specs/tab-search.md, decision 10). Cleared when it outgrows a few lists.
 */
const unitsCache = new Map<string, Units>();
const UNITS_CACHE_MAX = 8192;
let built = 0;

/** How many texts have been segmented so far (the cache's misses). Read by picker.test.ts. */
export function unitsBuilt() {
  return built;
}

/**
 * The matching work done so far, for the tests that pin decision 10 by counting work rather than
 * timing it: `tried`, the fields scoreField was asked to match a term against; `full`, those that
 * passed the letters-in-order check and went on to the tiers; `matched`, those that matched.
 */
const work = { tried: 0, full: 0, matched: 0 };

/** A copy of the matching work counted so far (`work`). Read by picker.test.ts. */
export function matchWork() {
  return { ...work };
}

function units(text: string): Units {
  const hit = unitsCache.get(text);
  if (hit) return hit;
  if (unitsCache.size >= UNITS_CACHE_MAX) unitsCache.clear();
  const u = segment(text);
  unitsCache.set(text, u);
  built++;
  return u;
}

function segment(text: string): Units {
  const g = graphemes(text);
  const clusters = g.map((x) => x.segment);
  const folded = clusters.map((c) => c.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase());
  const foldedIdx = folded.flatMap((f, i) => (f ? [i] : []));
  const foldedKeys = foldedIdx.map((i) => folded[i]!);
  return {
    clusters,
    keys: clusters.map((c) => c.normalize("NFC").toLowerCase()),
    folded,
    starts: g.map((x) => x.index),
    ends: g.map((x) => x.index + x.segment.length),
    foldedIdx,
    foldedKeys,
    foldedText: foldedKeys.join(""),
  };
}

/**
 * Whether the characters of `q` occur in `t` in order: true for every text a term can match in
 * any tier, so a false skips the field at once (most fields of most items, per key).
 */
function mayMatch(t: string, q: string) {
  let at = 0;
  for (const ch of q) {
    at = t.indexOf(ch, at);
    if (at < 0) return false;
    at += ch.length;
  }
  return true;
}

const isAlnum = (c: string | undefined) => !!c && /^[\p{L}\p{N}]/u.test(c);
const isLower = (c: string | undefined) => !!c && c !== c.toUpperCase() && c === c.toLowerCase();
const isUpper = (c: string | undefined) => !!c && c !== c.toLowerCase() && c === c.toUpperCase();

function isWordStart(clusters: string[], i: number) {
  const prev = clusters[i - 1];
  return i === 0 || !isAlnum(prev) || (isLower(prev) && isUpper(clusters[i]));
}

/** Index of `q` as a contiguous run in `t` at or after `from`, or -1. */
function indexOfRun(t: string[], q: string[], from = 0) {
  // Stryker disable next-line ArithmeticOperator: past the end t[i + k] is undefined, so no run is found there
  outer: for (let i = from; i + q.length <= t.length; i++) {
    for (let k = 0; k < q.length; k++) if (t[i + k] !== q[k]) continue outer;
    return i;
  }
  return -1;
}

/** Shortest-span alignment of `q` as a subsequence of `t`, earliest on a tie. */
function subsequence(t: string[], q: string[]): number[] | null {
  let best: number[] | null = null;
  const first = q[0]!;
  for (let s = t.indexOf(first); s >= 0; s = t.indexOf(first, s + 1)) {
    const pos = [s];
    let at = s + 1;
    for (let k = 1; k < q.length; k++) {
      const found = t.indexOf(q[k]!, at);
      if (found < 0) return best;
      pos.push(found);
      at = found + 1;
    }
    if (!best || at - s < best.at(-1)! + 1 - best[0]!) best = pos;
  }
  return best;
}

/** @param positions unit indices, ascending */
function toRanges(positions: number[], u: Units): Range[] {
  const out: Range[] = [];
  // Stryker disable next-line UnaryOperator: the first position starts a range whatever prev is, as no range is open
  let prev = -2;
  for (const p of positions) {
    const last = out[out.length - 1];
    if (last && p === prev + 1) last[1] = u.ends[p]!;
    else out.push([u.starts[p]!, u.ends[p]!]);
    prev = p;
  }
  return out;
}

/** @param length text length in clusters */
function score(tier: number, positions: number[], length: number, field: Field) {
  const start = positions[0]!;
  const gaps = positions.at(-1)! + 1 - start - positions.length;
  return (
    tier * 1000 +
    FIELD_WEIGHT[field] +
    Math.max(0, 200 - start * 10) +
    Math.max(0, 200 - gaps * 25) +
    Math.max(0, 200 - length * 2)
  );
}

const run = (start: number, n: number) => Array.from({ length: n }, (_, k) => start + k);

/**
 * Case-insensitive, NFC-normalised match of one term against one field's text: exact letters
 * first (tiers subsequence..exact), then with diacritics folded away (tier `folded`).
 */
export function scoreField(
  text: string,
  term: string,
  field: Field = "display",
): FieldMatch | null {
  if (!term) return null;
  work.tried++;
  const u = units(text);
  const qu = units(term);
  if (!mayMatch(u.foldedText, qu.foldedText)) return null;
  work.full++;
  const q = qu.keys;
  const t = u.keys;
  let tier: number;
  let positions: number[] | null;
  let start = indexOfRun(t, q);
  if (start === 0) {
    tier = t.length === q.length ? TIER.exact : TIER.prefix;
    positions = run(0, q.length);
  } else if (start > 0) {
    tier = TIER.substring;
    for (let i = start; i >= 0; i = indexOfRun(t, q, i + 1)) {
      if (isWordStart(u.clusters, i)) {
        tier = TIER.word;
        start = i;
        break;
      }
    }
    positions = run(start, q.length);
  } else {
    positions = subsequence(t, q);
    tier = TIER.subsequence;
  }
  if (!positions) {
    // diacritics folded away; clusters that fold to nothing (lone marks) are skipped
    const qf = qu.foldedKeys;
    const idx = u.foldedIdx;
    const tf = u.foldedKeys;
    if (!qf.length) return null;
    const at = indexOfRun(tf, qf);
    const found = at >= 0 ? run(at, qf.length) : subsequence(tf, qf);
    if (!found) return null;
    tier = TIER.folded;
    positions = found.map((i) => idx[i]!);
    work.matched++;
    return { tier, score: score(tier, found, tf.length, field), ranges: toRanges(positions, u) };
  }
  work.matched++;
  return { tier, score: score(tier, positions, t.length, field), ranges: toRanges(positions, u) };
}

function mergeRanges(a: Range[], b: Range[]): Range[] {
  const all = [...a, ...b].sort((x, y) => x[0] - y[0]);
  const out: Range[] = [];
  for (const [s, e] of all) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

/**
 * The id an item is selected by: a tab's, a workspace's, an add-on's, an add-on command's
 * (`<add-on id>/<command>`), a permission's, a pop-up bar row's or a bookmark's.
 */
export function itemId(item: AnyItem) {
  if (!("kind" in item)) return item.tabId;
  if (item.kind === "log") return item.logId;
  if (item.kind === "permission") return item.permissionId;
  if (item.kind === "popup") return item.popupId;
  if (item.kind === "download") return item.downloadId;
  if (item.kind === "split") return item.splitId;
  if (item.kind === "bookmark") return item.bookmarkId;
  if (item.kind === "api") return item.apiId;
  if (item.kind === "command") return item.commandId;
  if (item.kind === "allowance") return item.allowanceId;
  return item.kind === "addon" ? item.addonId : item.workspaceId;
}

/**
 * Every whitespace-separated term must match some field; per term the best field counts. A
 * workspace or an add-on matches by its name only; a download by its name, then by its host,
 * state word and workspace (docs/specs/downloads.md, Behaviour 6); a bookmark by its title, then
 * by its host and folders (docs/specs/bookmark-open.md); an add-on's command by its description (or
 * name) and the add-on's name, in the muted cell's field as a bookmark's folders are
 * (docs/specs/keyboard-logins.md behaviour 11).
 */
export function matchItem(item: AnyItem, query: string): Match | null {
  const terms = query.trim().split(/\s+/).filter(Boolean);
  const fields: [Field, string][] =
    "kind" in item
      ? item.kind === "download"
        ? [
            ["display", item.display],
            ["markers", downloadSearchText(item)],
          ]
        : item.kind === "bookmark"
          ? [
              ["display", item.display],
              ["url", item.host],
              ["workspace", item.path],
            ]
          : item.kind === "api"
            ? [
                ["display", item.display],
                ["markers", `${item.state} ${item.detail}`],
              ]
            : item.kind === "command"
              ? [
                  ["display", item.display],
                  ["workspace", item.addon],
                ]
              : [["display", item.display]]
      : [
          ["display", item.display],
          // A rename or a rule's label hides the page's title, which still finds the tab. A
          // prefix or suffix keeps it in the display, where its matches are highlighted.
          ...(item.title && !item.display.includes(item.title)
            ? [["title", item.title] satisfies [Field, string]]
            : []),
          ["url", item.url],
          ["workspace", item.workspaceName],
          ...(item.markers ? [["markers", item.markers] satisfies [Field, string]] : []),
        ];
  const highlights: Partial<Record<Field, Range[]>> = {};
  let score = 0;
  for (const term of terms) {
    let best: { field: Field; m: FieldMatch } | null = null;
    for (const [field, text] of fields) {
      const m = scoreField(text, term, field);
      if (m && (!best || m.score > best.m.score)) best = { field, m };
    }
    if (!best) return null;
    score += best.m.score;
    highlights[best.field] = mergeRanges(highlights[best.field] ?? [], best.m.ranges);
  }
  return { item, score, highlights };
}

const agentRank = (m: Match) => ("agent" in m.item && m.item.agent ? 1 : 0);
// Stryker disable next-line LogicalOperator: `closed`, when present, is always true (`closed?: true`)
const closedRank = (m: Match) => ("closed" in m.item && m.item.closed ? 1 : 0);

/**
 * Matches sorted by score, ties in input order except that an agent workspace's row never
 * ranks above a user's (docs/specs/tab-search.md, decision 6); a blank query lists every item
 * in order. `closedLast` puts every recently closed match after the open ones, each group still
 * by score (`[tabs] search_closed = "last"`, decision 3).
 */
export function filterItems(
  items: readonly AnyItem[],
  query: string,
  { closedLast = false }: { closedLast?: boolean } = {},
): Match[] {
  if (!query.trim()) return items.map((item) => ({ item, score: 0, highlights: {} }));
  // Stryker disable next-line ArrowFunction: an undefined group makes the difference NaN, which || passes over as it does 0
  const group = closedLast ? closedRank : () => 0;
  return items
    .map((item) => matchItem(item, query))
    .filter((m) => m !== null)
    .sort((a, b) => group(a) - group(b) || b.score - a.score || agentRank(a) - agentRank(b));
}

/** The marker words of a tab (docs/specs/tab-search.md, decision 4). */
export function markerWords({
  playing,
  muted,
  pinned,
  agent,
  closed,
}: {
  playing?: boolean;
  muted?: boolean;
  pinned?: boolean;
  agent?: boolean;
  closed?: boolean;
}) {
  return [
    playing && "playing",
    muted && "muted",
    pinned && "pinned",
    agent && "agent",
    closed && "closed",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * The section an item is listed under: a window's workspace, or recently closed; a download's
 * `active` or `recent`; an API row's `tokens` or none.
 */
export function sectionOf(item: AnyItem) {
  if ("kind" in item && item.kind === "download") return item.section;
  // `:api`'s tokens without a service, after the services (agent-apis behaviour 64).
  if ("kind" in item && item.kind === "api") return item.section ?? "";
  // `:mcp sites`: an agent's rows under its heading (agent-browser-parity behaviour 14).
  if ("kind" in item && item.kind === "allowance") return item.section;
  // Stryker disable next-line LogicalOperator: `closed` is only ever true when present
  if ("closed" in item && item.closed) return "closed";
  const window = "window" in item ? (item.window ?? 1) : 1;
  return "workspaceId" in item ? `${window}/${item.workspaceId}` : "";
}

export type PickerTabInfo = {
  title?: string | null;
  /** the name a `[[tab_rules]]` rule gives its address (docs/specs/tab-colors.md) */
  name?: TabName | null;
  url?: string | null;
  playing?: boolean;
  muted?: boolean;
  pinned?: boolean;
};

/**
 * Every tab of every workspace, workspace by workspace, in tab order. In this window the
 * current workspace comes first; the agent workspace always comes last (docs/specs/tab-search.md,
 * decisions 3 and 6). `window` numbers another window's items.
 */
export function pickerItems(
  state: Workspaces,
  info: (tabId: string) => PickerTabInfo | undefined,
  labels: TabLabels,
  { agentId = null, window }: { agentId?: string | null; window?: number } = {},
): PickerItem[] {
  const rank = (w: { id: string }) =>
    w.id === agentId ? 2 : w.id === state.active && window === undefined ? 0 : 1;
  const order = state.workspaces
    .map((w, wi) => ({ w, wi }))
    .sort((a, b) => rank(a.w) - rank(b.w) || a.wi - b.wi);
  return order.flatMap(({ w, wi }) =>
    w.tabs.map((tabId, ti) => {
      const { title, url, name, playing, muted, pinned } = info(tabId) ?? {};
      const label = Object.hasOwn(labels, tabId) ? labels[tabId]! : null;
      const agent = w.id === agentId;
      const markers = markerWords({ playing, muted, pinned, agent });
      return Object.freeze({
        tabId,
        workspaceId: w.id,
        workspaceName: w.name,
        workspaceIndex: wi + 1,
        tabIndex: ti + 1,
        title: title ?? "",
        url: url ?? "",
        label,
        display: displayLabel({ label, title, url, name }),
        active: w.id === state.active && w.activeTab === tabId,
        ...(markers ? { markers } : {}),
        ...(window !== undefined ? { window } : {}),
        ...(agent ? { agent: true } : {}),
        ...(playing ? { playing: true } : {}),
        ...(muted ? { muted: true } : {}),
        ...(pinned ? { pinned: true } : {}),
      });
    }),
  );
}

/**
 * One item per workspace, in workspace order, with its tab count (`isForeign` and `isTemporary`
 * tell the foreign and the temporary ones among them).
 * @param agentId the agent workspace's id
 */
export function workspaceItems(
  state: Workspaces,
  // Stryker disable next-line ArrowFunction: filter reads undefined as false too
  isForeign: (tabId: string) => boolean = () => false,
  agentId: string | null = null,
  // Stryker disable next-line ArrowFunction: filter reads undefined as false too
  isTemporary: (tabId: string) => boolean = () => false,
): WorkspaceItem[] {
  return state.workspaces.map((w, wi) =>
    Object.freeze({
      kind: "workspace",
      workspaceId: w.id,
      workspaceName: w.name,
      workspaceIndex: wi + 1,
      tabCount: w.tabs.length,
      foreignCount: w.tabs.filter(isForeign).length,
      temporaryCount: w.tabs.filter(isTemporary).length,
      // The agent workspace's row: `◇ agent` (docs/specs/vimma-mcp.md, decision 9).
      display: w.id === agentId ? `${AGENT_GLYPH} ${w.name}` : w.name,
      active: w.id === state.active,
      ...(w.id === agentId ? { agent: true } : {}),
    }),
  );
}

function update(s: PickerState, changes: Partial<PickerState>): PickerState {
  return Object.freeze({ ...s, ...changes });
}

/**
 * @param options the item selected at first (`itemId`); `typeFirst` is tab search's mode: typing
 *   from the first key, with `query` already typed (docs/specs/tab-search.md, decision 2);
 *   `closedLast` lists a query's closed matches after the open ones (filterItems)
 */
export function openPicker(
  items: readonly AnyItem[],
  {
    activeId = null,
    typeFirst = false,
    query = "",
    closedLast = false,
  }: { activeId?: string | null; typeFirst?: boolean; query?: string; closedLast?: boolean } = {},
): PickerState {
  const matches = filterItems(items, query, { closedLast });
  const at = query.trim() ? 0 : matches.findIndex((m) => itemId(m.item) === activeId);
  const mode = typeFirst ? "search" : "browse";
  return Object.freeze({
    items,
    query,
    mode,
    matches,
    selected: Math.max(0, at),
    ...(typeFirst ? { typeFirst } : {}),
    ...(closedLast ? { closedLast } : {}),
  });
}

export function pickerSelection(state: PickerState): Match | undefined {
  return state.matches[state.selected];
}

/**
 * New items (a tab opened, closed or retitled); the selected item stays selected if it survives.
 */
export function setPickerItems(state: PickerState, items: readonly AnyItem[]): PickerState {
  const current = pickerSelection(state);
  const id = current && itemId(current.item);
  const matches = filterItems(items, state.query, { closedLast: !!state.closedLast });
  const at = matches.findIndex((m) => itemId(m.item) === id);
  const selected = at >= 0 ? at : Math.max(0, Math.min(state.selected, matches.length - 1));
  return update(state, { items, matches, selected });
}

function select(s: PickerState, to: number) {
  const i = Math.max(0, Math.min(to, s.matches.length - 1));
  return i === s.selected || !s.matches.length ? s : update(s, { selected: i });
}

function setQuery(s: PickerState, query: string) {
  if (query === s.query) return s;
  const matches = filterItems(s.items, query, { closedLast: !!s.closedLast });
  return update(s, { query, matches, selected: 0 });
}

/**
 * First match of the section after (`+1`) or at/before (`-1`) the selection; only in the grouped
 * view (blank query).
 */
function jumpSection(s: PickerState, dir: 1 | -1) {
  if (s.query.trim()) return s;
  const ws = (i: number) => {
    // Stryker disable next-line OptionalChaining: the loops below read only rows 0 to length - 1, and an empty list never reaches them
    const item = s.matches[i]?.item;
    return item ? sectionOf(item) : undefined;
  };
  const startOf = (i: number) => {
    while (i > 0 && ws(i - 1) === ws(i)) i--;
    return i;
  };
  if (dir > 0) {
    let i = s.selected;
    while (i < s.matches.length && ws(i) === ws(s.selected)) i++;
    return i < s.matches.length ? select(s, i) : s;
  }
  const here = startOf(s.selected);
  if (s.selected > here) return select(s, here);
  return here > 0 ? select(s, startOf(here - 1)) : s;
}

/**
 * `tab` / `shift+tab` (docs/specs/tab-search.md, decision 7): the next or previous section, with
 * a query too. Blank, as `right` / `left`; with a query, the best match of the next or previous
 * section, in the order the sections are listed.
 */
function tabSection(s: PickerState, dir: 1 | -1) {
  if (!s.query.trim()) return jumpSection(s, dir);
  const current = pickerSelection(s);
  if (!current) return s;
  const order = [...new Set(s.items.map(sectionOf))];
  const here = order.indexOf(sectionOf(current.item));
  for (let i = here + dir; i >= 0 && i < order.length; i += dir) {
    const at = s.matches.findIndex((m) => sectionOf(m.item) === order[i]);
    if (at >= 0) return select(s, at);
  }
  return s;
}

/**
 * `ctrl+x` in tab search (docs/specs/tab-search.md decision 7, since changed): closes the
 * selected open tab, and the selection moves to the next open tab's row (the one before, at the
 * end), as `x` does in the side panel, so the refresh after the close keeps it there. A pinned tab is
 * refused with the side panel's text; a recently closed row and other pickers' rows do nothing.
 */
function closeSelected(s: PickerState) {
  const m = pickerSelection(s);
  if (!m || "kind" in m.item || m.item.closed) return { state: s, effect: null };
  if (m.item.pinned) return { state: s, effect: { type: "refuse" as const, text: PINNED_TEXT } };
  // The next open tab's row, else the one before: a closed row would end a run of ctrl+x.
  const open = (i: number) => {
    // Stryker disable next-line OptionalChaining: the loops below test the index against the list's ends before they call it
    const item = s.matches[i]?.item;
    return !!item && !("kind" in item) && !item.closed;
  };
  let next = s.selected + 1;
  while (next < s.matches.length && !open(next)) next++;
  if (next >= s.matches.length) {
    next = s.selected - 1;
    while (next > 0 && !open(next)) next--;
  }
  return { state: select(s, next), effect: { type: "closeTab" as const, id: m.item.tabId } };
}

const TYPED: Record<string, string> = { space: " ", minus: "-", plus: "+" };

/**
 * The character a key types in search mode, or null.
 * @param key formatKey text
 */
export function typedChar(key: string) {
  if (key in TYPED) return TYPED[key]!;
  if ([...key].length === 1) return key;
  const shifted = /^shift\+([a-z])$/.exec(key);
  return shifted ? shifted[1]!.toUpperCase() : null;
}

/** One key (formatKey text) in the picker. */
export function pickerKey(
  state: PickerState,
  key: string,
): { state: PickerState; effect: PickerEffect } {
  const done = (s: PickerState, effect: PickerEffect = null) => ({ state: s, effect });
  switch (key) {
    // ctrl+j and ctrl+k too, as in a page's suggestion list (issue #1847): plain j and k type
    // in a type-first picker, and neither chord edits the query.
    case "down":
    case "ctrl+n":
    case "ctrl+j":
      return done(select(state, state.selected + 1));
    case "up":
    case "ctrl+p":
    case "ctrl+k":
      return done(select(state, state.selected - 1));
    case "enter": {
      const m = pickerSelection(state);
      if (m && "closed" in m.item && m.item.closed) {
        return done(state, { type: "reopen", id: m.item.tabId });
      }
      if (m && "kind" in m.item && m.item.kind === "permission") {
        return done(state, { type: "permission", op: "next", id: m.item.permissionId });
      }
      if (m && "kind" in m.item && m.item.kind === "download") {
        return done(state, { type: "download", key, id: m.item.downloadId });
      }
      // A service's row opens its view (docs/specs/agent-apis.md behaviour 60).
      if (m && "kind" in m.item && m.item.kind === "api") {
        return done(state, { type: "api", key, id: m.item.apiId });
      }
      return done(state, m ? { type: "select", id: itemId(m.item) } : null);
    }
    case "tab":
      return done(tabSection(state, 1));
    case "shift+tab":
      return done(tabSection(state, -1));
    // Not ctrl+w, which deletes a word of the query below, nor ctrl+d, which live grep's
    // preview scrolls with: ctrl+x types nothing and edits nothing (tab-search decision 7).
    case "ctrl+x":
      return closeSelected(state);
  }
  if (state.mode === "browse") {
    switch (key) {
      case "j":
        return done(select(state, state.selected + 1));
      case "k":
        return done(select(state, state.selected - 1));
      case "right":
        return done(jumpSection(state, 1));
      case "left":
        return done(jumpSection(state, -1));
      case "/":
        return done(update(state, { mode: "search" }));
      case "esc":
      case "q":
        return done(state, { type: "close" });
      default: {
        const m = pickerSelection(state);
        if (key === "m" && m && "kind" in m.item && m.item.kind === "workspace") {
          return done(state, { type: "move", id: m.item.workspaceId });
        }
        // The split picker's digits show that split at once (multiple-splits behaviour 7).
        if (/^[1-9]$/.test(key)) {
          const split = state.items.find(
            (i) => "kind" in i && i.kind === "split" && i.splitId === key,
          );
          if (split) return done(state, { type: "select", id: key });
        }
        const op = Object.hasOwn(ADDON_KEYS, key) ? ADDON_KEYS[key] : undefined;
        if (op && m && "kind" in m.item && m.item.kind === "addon") {
          return done(state, { type: "addon", op, id: m.item.addonId });
        }
        if (m && "kind" in m.item && m.item.kind === "download") {
          if (DOWNLOAD_PICKER_KEYS.includes(key)) {
            return done(state, { type: "download", key, id: m.item.downloadId });
          }
        }
        if (m && "kind" in m.item && m.item.kind === "api" && API_LIST_KEYS.includes(key)) {
          return done(state, { type: "api", key, id: m.item.apiId });
        }
        if (key === MCP_SITES_KEY && m && "kind" in m.item && m.item.kind === "allowance") {
          return done(state, { type: "allowance", id: m.item.allowanceId });
        }
        const pop = Object.hasOwn(PERMISSION_KEYS, key) ? PERMISSION_KEYS[key] : undefined;
        if (pop && m && "kind" in m.item && m.item.kind === "permission") {
          return done(state, { type: "permission", op: pop, id: m.item.permissionId });
        }
        return done(state);
      }
    }
  }
  switch (key) {
    case "esc":
      // Tab search has no browse mode: Esc closes it (tab-search decision 2).
      if (state.typeFirst) return done(state, { type: "close" });
      return done(update(state, { mode: "browse" }));
    case "backspace":
      return done(setQuery(state, [...state.query].slice(0, -1).join("")));
    case "ctrl+u":
      return done(setQuery(state, ""));
    case "ctrl+w":
      return done(setQuery(state, deleteWordBackward(state.query)));
  }
  const ch = typedChar(key);
  return done(ch === null ? state : setQuery(state, state.query + ch));
}
