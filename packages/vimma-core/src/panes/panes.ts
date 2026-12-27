/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The pane tree (spec m3-m4-core-models): an immutable tree of splits and leaves that the host
 * mirrors onto the split view, one `<browser>` per leaf. Every operation is pure and returns a new
 * frozen state; a no-op returns the input state itself (zoom included).
 */

export type Leaf = { readonly type: "leaf"; readonly pane: string; readonly tab: string };
/**
 * `axis: "x"` lays children out left → right, `"y"` top → bottom. ≥ 2 children, one ratio each,
 * ratios ≥ MIN_RATIO summing to 1, and no child split has its parent's axis (canonical form)
 * unless flattening it would push a pane below MIN_RATIO.
 */
export type Split = {
  readonly type: "split";
  readonly axis: Axis;
  readonly children: readonly PaneNode[];
  readonly ratios: readonly number[];
};
export type PaneNode = Leaf | Split;
export type Axis = "x" | "y";
/**
 * `mru` lists every pane, most recently focused first (`mru[0] === focus`); `next` mints pane ids.
 * `layout`, when set, is the last preset applied (layouts.ts, docs/specs/tiling-layouts.md);
 * every operation here keeps it, as tmux keeps a window's last layout across manual changes.
 * `hidden`, when true, keeps the tree as a view that is not shown: another tab of the workspace
 * shows alone (docs/specs/side-panel-unsplit.md decision 20); every operation keeps it too.
 */
export type Panes = {
  readonly root: PaneNode;
  readonly focus: string;
  readonly mru: readonly string[];
  readonly zoom: string | null;
  readonly next: number;
  readonly layout?: string;
  readonly hidden?: true;
};
export type Direction = "left" | "down" | "up" | "right";
export type SplitDirection = "vertical" | "horizontal";
export type ResizeDirection = "wider" | "narrower" | "taller" | "shorter";
export type LayoutRect = { x: number; y: number; width: number; height: number };
export type PaneRect = { pane: string; tab: string; rect: LayoutRect };
export type SplitRefusal = { code: "no-space" | "max-panes"; message: string };
/**
 * `max`: the most live panes (leaves) a tree may have; a split past it is refused. Unbounded by
 * default; the host passes config `[panes] max` (default PANES_MAX_DEFAULT).
 */
export type SplitOptions = { max?: number };

/** Smallest share of a split a pane can have: splits and resizes never go below it. */
export const MIN_RATIO = 0.1;

/**
 * Default of config `[panes] max`. Eight, because four (Zen's `MAX_TABS`) leaves a large screen
 * half used; a small screen lowers it in config.toml.
 */
export const PANES_MAX_DEFAULT = 8;
/** Largest `[panes] max` the config accepts. */
export const PANES_MAX_LIMIT = 16;

export type PaneErrorCode =
  | "unknown-pane"
  | "tab-shown"
  | "last-pane"
  | "bad-direction"
  | "bad-amount"
  | "bad-max"
  | "bad-tabs";

export class PaneError extends Error {
  // `declare`, because a plain field declaration survives type erasure (ADR-027, decision 5).
  declare code: PaneErrorCode;

  constructor(code: PaneErrorCode, message: string) {
    super(message);
    this.name = "PaneError";
    this.code = code;
  }
}

const SPLIT_AXIS: Record<SplitDirection, Axis> = { vertical: "x", horizontal: "y" };
const RESIZE: Record<ResizeDirection, [Axis, 1 | -1]> = {
  wider: ["x", 1],
  narrower: ["x", -1],
  taller: ["y", 1],
  shorter: ["y", -1],
};
const DIRECTIONS: readonly string[] = ["left", "down", "up", "right"];
const EPS = 1e-9;
const UNIT = Object.freeze({ x: 0, y: 0, width: 1, height: 1 });

function leafNode(pane: string, tab: string): Leaf {
  return Object.freeze({ type: "leaf", pane, tab });
}

/**
 * Builds a split in canonical form: a single child is returned as is (sibling promotion) and
 * child splits on the same axis are flattened into this one, scaling their ratios, unless that
 * would push one of their panes below MIN_RATIO.
 */
export function makeSplit(
  axis: Axis,
  children: readonly PaneNode[],
  ratios: readonly number[],
): PaneNode {
  if (children.length === 1) return children[0]!;
  const kids: PaneNode[] = [];
  const rs: number[] = [];
  children.forEach((c, i) => {
    const r = ratios[i]!;
    if (
      // Stryker disable next-line ConditionalExpression: a leaf has no axis, so the axis test
      // below already refuses it.
      c.type === "split" &&
      c.axis === axis &&
      c.ratios.every((cr) => cr * r >= MIN_RATIO - EPS)
    ) {
      kids.push(...c.children);
      rs.push(...c.ratios.map((cr) => cr * r));
    } else {
      kids.push(c);
      rs.push(r);
    }
  });
  return Object.freeze({
    type: "split",
    axis,
    children: Object.freeze(kids),
    ratios: Object.freeze(rs),
  });
}

function update(s: Panes, changes: Partial<Panes>): Panes {
  return Object.freeze({ ...s, ...changes });
}

/** Focuses `paneId` (moving it to the front of the MRU order) and clears the zoom. */
function focused(s: Panes, paneId: string, changes: Partial<Panes> = {}): Panes {
  const mru = Object.freeze([paneId, ...(changes.mru ?? s.mru).filter((p) => p !== paneId)]);
  return update(s, { ...changes, focus: paneId, mru, zoom: null });
}

/** Child indices from the root to the leaf showing `paneId`, or null. */
function pathTo(node: PaneNode, paneId: string): number[] | null {
  if (node.type === "leaf") return node.pane === paneId ? [] : null;
  for (let i = 0; i < node.children.length; i++) {
    const p = pathTo(node.children[i]!, paneId);
    if (p) return [i, ...p];
  }
  return null;
}

function mustPath(s: Panes, paneId: string): number[] {
  const p = pathTo(s.root, paneId);
  if (!p) throw new PaneError("unknown-pane", `no pane "${paneId}"`);
  return p;
}

/**
 * The node at `path`. `T` names the kind the caller knows is there: a type argument rather than an
 * `as` around the call, because Stryker leaves every mutant inside an `as` expression untested.
 */
function nodeAt<T extends PaneNode = PaneNode>(node: PaneNode, path: readonly number[]): T {
  let n = node;
  for (const i of path) n = (n as Split).children[i]!;
  return n as T;
}

/** Replaces the node at `path`, rebuilding (and re-canonicalising) every ancestor. */
function replaceAt(node: PaneNode, path: readonly number[], replacement: PaneNode): PaneNode {
  if (path.length === 0) return replacement;
  const split = node as Split;
  const [i, ...rest] = path;
  const children = split.children.slice();
  children[i!] = replaceAt(children[i!]!, rest, replacement);
  return makeSplit(split.axis, children, split.ratios);
}

function firstLeaf(node: PaneNode): Leaf {
  return node.type === "leaf" ? node : firstLeaf(node.children[0]!);
}

/** One pane, `p1`, showing `tabId`. */
export function createPanes(tabId: string): Panes {
  return Object.freeze({
    root: leafNode("p1", tabId),
    focus: "p1",
    mru: Object.freeze(["p1"]),
    zoom: null,
    next: 2,
  });
}

/**
 * Shares for a row of `n` panes: `ratios` normalised to sum 1, any below MIN_RATIO raised to it
 * and the rest scaled down to make room; equal shares when `ratios` is missing or unusable.
 */
function rowShares(n: number, ratios: readonly number[] | undefined): number[] {
  const equal = Array.from({ length: n }, () => 1 / n);
  if (!ratios || ratios.length !== n || !ratios.every((r) => Number.isFinite(r) && r > 0)) {
    return equal;
  }
  const sum = ratios.reduce((a, b) => a + b, 0);
  let shares = ratios.map((r) => r / sum);
  // Each pass fixes at least one more share at MIN_RATIO, so n passes settle it.
  // Stryker disable next-line EqualityOperator,UpdateOperator: the break ends the loop first
  for (let pass = 0; pass < n; pass++) {
    const low = shares.map((r) => r < MIN_RATIO - EPS);
    if (!low.some(Boolean)) break;
    const free = shares.reduce((a, r, i) => (low[i] ? a : a + r), 0);
    const room = 1 - MIN_RATIO * low.filter(Boolean).length;
    shares = shares.map((r, i) => (low[i] ? MIN_RATIO : (r * room) / free));
  }
  return shares;
}

/**
 * Panes side by side, left → right, one per tab in `tabIds`: a split made outside Vimma (Firefox's
 * own split view lays its tabs out in a row) adopted as a tree. `ratios`: each pane's share, in
 * any unit (normalised, clamped at MIN_RATIO; unusable: equal shares). `focus`: the tab whose pane
 * has focus (default, or not in the row: the first).
 */
export function createRow(
  tabIds: readonly string[],
  { ratios, focus: focusTab }: { ratios?: readonly number[]; focus?: string } = {},
): Panes {
  if (!tabIds.length) throw new PaneError("bad-tabs", "a row needs at least one tab");
  if (new Set(tabIds).size !== tabIds.length) {
    throw new PaneError("tab-shown", "a tab can be shown in one pane only");
  }
  // Stryker disable next-line ConditionalExpression: a row of one builds this same single pane
  if (tabIds.length === 1) return createPanes(tabIds[0]!);
  const kids = tabIds.map((t, i) => leafNode(`p${i + 1}`, t));
  const root = makeSplit("x", kids, rowShares(kids.length, ratios));
  // Stryker disable next-line StringLiteral: no tab id is "" or the mutant's text
  const focus = `p${Math.max(0, tabIds.indexOf(focusTab ?? "")) + 1}`;
  const mru = Object.freeze([focus, ...kids.map((k) => k.pane).filter((p) => p !== focus)]);
  return Object.freeze({ root, focus, mru, zoom: null, next: kids.length + 1 });
}

/** Leaves in reading order. */
export function leaves(s: Panes): Leaf[] {
  const out: Leaf[] = [];
  const walk = (n: PaneNode) => (n.type === "leaf" ? out.push(n) : n.children.forEach(walk));
  walk(s.root);
  return out;
}

export function paneOfTab(s: Panes, tabId: string): string | undefined {
  return leaves(s).find((l) => l.tab === tabId)?.pane;
}

function splitAxis(direction: SplitDirection): Axis {
  const axis = SPLIT_AXIS[direction];
  if (!axis) throw new PaneError("bad-direction", `bad split direction "${direction}"`);
  return axis;
}

function checkMax(max: unknown): number {
  if (max === Infinity || (Number.isInteger(max) && (max as number) >= 1)) {
    return max as number;
  }
  throw new PaneError("bad-max", `max panes must be a positive integer, got ${String(max)}`);
}

/**
 * Why `split` would refuse, or null when it would not: `max-panes` when the tree already has
 * `max` leaves (checked first), `no-space` (tmux: "no space for new pane") when splitting along
 * the parent's axis would halve the pane's share below MIN_RATIO.
 */
export function splitRefusal(
  s: Panes,
  paneId: string,
  direction: SplitDirection,
  { max = Infinity }: SplitOptions = {},
): SplitRefusal | null {
  const axis = splitAxis(direction);
  const path = mustPath(s, paneId);
  const limit = checkMax(max);
  if (leaves(s).length >= limit) {
    return { code: "max-panes", message: `at most ${limit} pane${limit === 1 ? "" : "s"}` };
  }
  if (path.length === 0) return null;
  const parent = nodeAt<Split>(s.root, path.slice(0, -1));
  const share = parent.ratios[path.at(-1)!]!;
  return parent.axis === axis && share / 2 < MIN_RATIO - EPS
    ? { code: "no-space", message: `no space for a new pane next to ${paneId}` }
    : null;
}

/**
 * Splits `paneId`; the new pane shows `newTabId`, goes right after it and gets focus.
 * `vertical` = split right (`:vsplit`), `horizontal` = split down (`:split`). Returns the input
 * unchanged when `splitRefusal` gives a reason (`max` live panes, or no space).
 */
export function split(
  s: Panes,
  paneId: string,
  direction: SplitDirection,
  newTabId: string,
  options: SplitOptions = {},
): Panes {
  const axis = splitAxis(direction);
  const path = mustPath(s, paneId);
  if (paneOfTab(s, newTabId) !== undefined) {
    throw new PaneError("tab-shown", `tab "${newTabId}" is already shown in a pane`);
  }
  if (splitRefusal(s, paneId, direction, options)) return s;
  const id = `p${s.next}`;
  const fresh = leafNode(id, newTabId);
  const leaf = nodeAt(s.root, path);
  // Stryker disable next-line MethodExpression: the leaf has no axis, so the else branch runs, and
  // replaceAt's makeSplit flattens its halves into the same tree (splitRefusal kept them roomy).
  const parentPath = path.slice(0, -1);
  const parent = path.length ? nodeAt<Split>(s.root, parentPath) : null;
  let root: PaneNode;
  // Stryker disable next-line ConditionalExpression: the else branch builds the same tree, as the
  // MethodExpression note above says: replaceAt's makeSplit flattens the halves into the parent.
  if (parent && parent.axis === axis) {
    const i = path[path.length - 1]!;
    const half = parent.ratios[i]! / 2;
    const children = parent.children.slice();
    const ratios = parent.ratios.slice();
    children.splice(i + 1, 0, fresh);
    ratios.splice(i, 1, half, half);
    root = replaceAt(s.root, parentPath, makeSplit(axis, children, ratios));
  } else {
    root = replaceAt(s.root, path, makeSplit(axis, [leaf, fresh], [0.5, 0.5]));
  }
  return focused(s, id, { root, next: s.next + 1 });
}

/**
 * Removes a pane; its share goes to the previous sibling (the next one if it was first). A split
 * left with one child is replaced by it. Focus, if it was here, goes to the absorbing sibling.
 */
export function closePane(s: Panes, paneId: string): Panes {
  const path = mustPath(s, paneId);
  if (path.length === 0) throw new PaneError("last-pane", "cannot close the last pane");
  const parentPath = path.slice(0, -1);
  const parent = nodeAt<Split>(s.root, parentPath);
  const i = path[path.length - 1]!;
  const children = parent.children.filter((_, k) => k !== i);
  const ratios = parent.ratios.filter((_, k) => k !== i);
  const j = i > 0 ? i - 1 : 0;
  ratios[j] = ratios[j]! + parent.ratios[i]!;
  const absorber = children[j]!;
  const root = replaceAt(s.root, parentPath, makeSplit(parent.axis, children, ratios));
  const mru = s.mru.filter((p) => p !== paneId);
  const focus = s.focus === paneId ? firstLeaf(absorber).pane : s.focus;
  return focused(s, focus, { root, mru });
}

function layoutNode(node: PaneNode, rect: LayoutRect, round: boolean, out: PaneRect[]): void {
  if (node.type === "leaf") {
    out.push({ pane: node.pane, tab: node.tab, rect });
    return;
  }
  const horizontal = node.axis === "x";
  const start = horizontal ? rect.x : rect.y;
  const size = horizontal ? rect.width : rect.height;
  const n = node.children.length;
  const edges = [start];
  let cum = 0;
  for (let i = 0; i < n - 1; i++) {
    cum += node.ratios[i]!;
    const edge = start + size * cum;
    edges.push(round ? Math.round(edge) : edge);
  }
  edges.push(start + size);
  node.children.forEach((child, i) => {
    const a = edges[i]!;
    const b = edges[i + 1]!;
    layoutNode(
      child,
      horizontal
        ? { x: a, y: rect.y, width: b - a, height: rect.height }
        : { x: rect.x, y: a, width: rect.width, height: b - a },
      round,
      out,
    );
  });
}

/**
 * Pane rectangles inside `rect`, in reading order. A zoomed state yields the zoomed pane alone.
 * Interior edges are rounded to whole pixels (edges, not widths, so neighbours share one edge and
 * integer input tiles exactly); `{ round: false }` gives the exact fractional edges.
 */
export function layout(
  s: Panes,
  rect: LayoutRect,
  { round = true }: { round?: boolean } = {},
): PaneRect[] {
  const r = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  if (s.zoom !== null) {
    const leaf = nodeAt<Leaf>(s.root, mustPath(s, s.zoom));
    return [{ pane: leaf.pane, tab: leaf.tab, rect: r }];
  }
  const out: PaneRect[] = [];
  layoutNode(s.root, r, round, out);
  return out;
}

/**
 * The pane across the focused pane's `direction` edge, as tmux picks it: of all panes touching
 * that edge and overlapping the focused pane, the most recently used. Undefined at the window edge.
 */
function neighbour(s: Panes, direction: Direction): string | undefined {
  if (!DIRECTIONS.includes(direction)) {
    throw new PaneError("bad-direction", `bad direction "${direction}"`);
  }
  const rects = layout(update(s, { zoom: null }), UNIT, { round: false });
  const a = rects.find((r) => r.pane === s.focus)!.rect;
  const across = direction === "left" || direction === "right";
  const touches = (b: LayoutRect) => {
    switch (direction) {
      // Edges an exact EPS apart never come out of layout(): EPS is 1e-9 of a unit square.
      case "left":
        // Stryker disable next-line EqualityOperator: see above
        return Math.abs(b.x + b.width - a.x) < EPS;
      case "right":
        // Stryker disable next-line EqualityOperator: see above
        return Math.abs(a.x + a.width - b.x) < EPS;
      case "up":
        // Stryker disable next-line EqualityOperator: see above
        return Math.abs(b.y + b.height - a.y) < EPS;
      default:
        // Stryker disable next-line EqualityOperator: see above
        return Math.abs(a.y + a.height - b.y) < EPS;
    }
  };
  const overlaps = (b: LayoutRect) =>
    across
      ? // Stryker disable next-line EqualityOperator: as in touches, never exactly EPS
        Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > EPS
      : // Stryker disable next-line EqualityOperator: as in touches, never exactly EPS
        Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > EPS;
  const candidates = new Set(
    rects
      .filter(
        // Stryker disable next-line ConditionalExpression: the focused pane never touches its own
        // edge (that needs a width or height of 0), so touches() already leaves it out.
        (r) => r.pane !== s.focus && touches(r.rect) && overlaps(r.rect),
      )
      .map((r) => r.pane),
  );
  return s.mru.find((p) => candidates.has(p));
}

/** Moves focus to the geometric neighbour; no neighbour (no wrap) → unchanged. */
export function focus(s: Panes, direction: Direction): Panes {
  const target = neighbour(s, direction);
  return target === undefined ? s : focused(s, target);
}

export function focusPane(s: Panes, paneId: string): Panes {
  mustPath(s, paneId);
  return s.focus === paneId ? s : focused(s, paneId);
}

/**
 * Moves focus `step` panes on in reading order (`leaves()`), wrapping both ways; negative steps
 * go back (docs/specs/pane-order.md decision 8). Through `focusPane`, so it updates the MRU and
 * ends a zoom as the focus keys do; landing on the focused pane changes nothing.
 */
export function cyclePane(s: Panes, step: number): Panes {
  const order = leaves(s);
  const at = order.findIndex((l) => l.pane === s.focus);
  const n = order.length;
  return focusPane(s, order[(((at + step) % n) + n) % n]!.pane);
}

/** Exchanges the focused leaf with its neighbour; focus stays on the (moved) pane. */
export function swap(s: Panes, direction: Direction): Panes {
  const other = neighbour(s, direction);
  if (other === undefined) return s;
  const pa = mustPath(s, s.focus);
  const pb = mustPath(s, other);
  const a = nodeAt(s.root, pa);
  const b = nodeAt(s.root, pb);
  const root = replaceAt(replaceAt(s.root, pa, b), pb, a);
  return update(s, { root, zoom: null });
}

/** Zooms the focused pane, or unzooms. */
export function toggleZoom(s: Panes): Panes {
  return update(s, { zoom: s.zoom === null ? s.focus : null });
}

/**
 * Moves a zoom `step` panes on in reading order, wrapping both ways; an unzoomed tree zooms its
 * focused pane instead (docs/specs/zoom-next-pane.md design decisions 2, 3 and 12). Focus, zoom
 * and MRU change in one state, so the zoomed pane stays the focused one and the host never sees
 * an unzoomed state between two zoomed ones; landing on the zoomed pane changes nothing.
 */
export function cycleZoom(s: Panes, step: number): Panes {
  if (s.zoom === null) return toggleZoom(s);
  const order = leaves(s);
  const at = order.findIndex((l) => l.pane === s.focus);
  const n = order.length;
  const target = order[(((at + step) % n) + n) % n]!.pane;
  return target === s.focus ? s : update(focused(s, target), { zoom: target });
}

/** Indices of a split's other children, nearest to `i` first (the next one before the previous). */
function nearestFirst(i: number, n: number): number[] {
  const out: number[] = [];
  // Stryker disable next-line EqualityOperator: at d = n both indices are out of range
  for (let d = 1; d < n; d++) {
    if (i + d < n) out.push(i + d);
    if (i - d >= 0) out.push(i - d);
  }
  return out;
}

/**
 * Grows or shrinks the focused pane's share of its nearest ancestor split on the matching axis.
 * Growing takes from the siblings nearest first, each down to MIN_RATIO; shrinking gives to the
 * next sibling (previous if last) and stops at MIN_RATIO. Clamped, never rejected.
 * @param amount  a share of the split, e.g. 0.05
 */
export function resize(s: Panes, direction: ResizeDirection, amount: number): Panes {
  const spec = RESIZE[direction];
  if (!spec) throw new PaneError("bad-direction", `bad resize direction "${direction}"`);
  if (!(amount > 0 && Number.isFinite(amount))) {
    throw new PaneError("bad-amount", `resize amount must be positive, got ${amount}`);
  }
  const [axis, sign] = spec;
  const path = mustPath(s, s.focus);
  // Stryker disable next-line ArithmeticOperator: the extra steps reach the leaf, which has no axis
  for (let k = path.length - 1; k >= 0; k--) {
    const at = path.slice(0, k);
    const node = nodeAt<Split>(s.root, at);
    if (node.axis !== axis) continue;
    const i = path[k]!;
    const n = node.ratios.length;
    const ratios = node.ratios.slice();
    /** Moves up to `want` from `from` (not below MIN_RATIO) to `to`; returns what moved. */
    const move = (from: number, to: number, want: number) => {
      const spare = ratios[from]! - MIN_RATIO;
      // Stryker disable next-line EqualityOperator: a spare of 0 moves 0 below as well
      if (spare <= 0) return 0;
      const give = Math.min(want, spare);
      ratios[from] = give === spare ? MIN_RATIO : ratios[from]! - give;
      ratios[to] = ratios[to]! + give;
      return give;
    };
    let moved = 0;
    // Stryker disable next-line EqualityOperator: sign is 1 or -1, never 0
    if (sign > 0) {
      for (const j of nearestFirst(i, n)) {
        moved += move(j, i, amount - moved);
        // Stryker disable next-line ConditionalExpression,EqualityOperator: once moved reaches
        // amount, the next asks move() for nothing, or for a rounding error back.
        if (moved >= amount) break;
      }
    } else {
      moved = move(i, i < n - 1 ? i + 1 : i - 1, amount);
    }
    if (moved <= 0) return s;
    const root = replaceAt(s.root, at, makeSplit(axis, node.children, ratios));
    return update(s, { root, zoom: null });
  }
  return s;
}

/** Shows another tab in a pane (switching tabs in the focused pane). */
export function setPaneTab(s: Panes, paneId: string, tabId: string): Panes {
  const path = mustPath(s, paneId);
  const leaf = nodeAt<Leaf>(s.root, path);
  if (leaf.tab === tabId) return s;
  if (paneOfTab(s, tabId) !== undefined) {
    throw new PaneError("tab-shown", `tab "${tabId}" is already shown in a pane`);
  }
  return update(s, { root: replaceAt(s.root, path, leafNode(paneId, tabId)) });
}

/** Whether `s` is a hidden view (docs/specs/side-panel-unsplit.md decision 20). */
export function isHidden(s: Panes): boolean {
  return s.hidden === true;
}

/** The same tree kept as a view that is not shown: panes, sizes, focus, zoom and preset stay. */
export function hideView(s: Panes): Panes {
  return isHidden(s) ? s : Object.freeze({ ...s, hidden: true });
}

/** The view shown again, as it was. */
export function showView(s: Panes): Panes {
  if (!isHidden(s)) return s;
  const shown: { -readonly [K in keyof Panes]: Panes[K] } = { ...s };
  delete shown.hidden;
  return Object.freeze(shown);
}

export type PickTabOptions = { opened?: boolean; canJoin?: boolean; newTab?: "alone" | "pane" };
export type PickTab = {
  panes: Panes;
  change: "none" | "focus" | "show" | "replace" | "beside" | "hide";
};

/**
 * What selecting `tabId` does to the view (docs/specs/side-panel-unsplit.md decisions 21-23).
 * A pane's tab: that pane gets focus, and a hidden view shows again ("show"). Any other tab
 * hides the view, kept as it was, and shows alone ("hide"), except a new foreground tab
 * (`opened`) that may join while the view shows: with config `[panes] new_tab = "pane"` it takes
 * the focused pane's place ("replace", m4-split-panes' user story), and with the default
 * "alone" it shows alone and the caller puts it beside the split ("beside",
 * docs/specs/new-tab-in-split.md). Outside a hidden view nothing changes.
 */
export function pickTab(
  s: Panes,
  tabId: string,
  // Stryker disable next-line StringLiteral: newTab is only compared with "pane"
  { opened = false, canJoin = true, newTab = "alone" }: PickTabOptions = {},
): PickTab {
  const pane = paneOfTab(s, tabId);
  if (pane !== undefined) {
    if (isHidden(s)) return { panes: focusPane(showView(s), pane), change: "show" };
    if (pane === s.focus) return { panes: s, change: "none" };
    return { panes: focusPane(s, pane), change: "focus" };
  }
  if (isHidden(s)) return { panes: s, change: "none" };
  if (opened && canJoin && newTab === "pane") {
    return { panes: setPaneTab(s, s.focus, tabId), change: "replace" };
  }
  return { panes: hideView(s), change: opened && canJoin ? "beside" : "hide" };
}
