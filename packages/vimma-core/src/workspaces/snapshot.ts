/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Versioned JSON for the workspace + pane state (spec m3-m4-core-models). The host keeps
 * `toSnapshot(state)` in each window's `vimma-workspaces` SessionStore value and restores it with
 * `readSnapshot`, which migrates older schemas and validates every invariant, failing with the
 * JSON path of the first problem.
 * Contract fixtures: tests/contract/state/v<n>/.
 */

import type { Workspaces } from "./workspaces.ts";
import type { WorkspaceState } from "./workspaces.ts";
import type { Panes } from "../panes/panes.ts";
import type { PaneNode } from "../panes/panes.ts";
import type { TabLabels, TabLabelWarning } from "./tablabels.ts";
import type { NumberedSplit, Splits } from "../panes/splits.ts";
import { MIN_RATIO } from "../panes/panes.ts";
import { isLayoutName } from "../panes/layouts.ts";
import { isWorkspaceId, splitsOf } from "./workspaces.ts";
import { MAX_SPLITS_LIMIT } from "../panes/splits.ts";
import { pruneTabLabels, readTabLabels, writeTabLabels } from "./tablabels.ts";

/**
 * A step from schema n to n + 1: a schema-n document in, its schema-n + 1 form out (checked).
 */
export type SnapshotMigration = (raw: Record<string, unknown>) => unknown;

export const SCHEMA_VERSION = 1;

/**
 * `SNAPSHOT_MIGRATIONS[n]` upgrades a schema-n snapshot to n + 1. Schema 1 is the first.
 */
export const SNAPSHOT_MIGRATIONS: Readonly<Record<number, SnapshotMigration>> = Object.freeze({});

export type SnapshotErrorCode = "invalid" | "bad-json" | "unsupported-schema" | "bad-migration";

export class SnapshotError extends Error {
  // `declare`, because a plain field declaration survives type erasure (ADR-027, decision 5).
  declare code: SnapshotErrorCode;
  declare path: string;

  /**
   * @param path JSON path of the offending value, "" for the whole document
   */
  constructor(code: SnapshotErrorCode, path: string, message: string) {
    super(`${path || "<root>"}: ${message}`);
    this.name = "SnapshotError";
    this.code = code;
    this.path = path;
  }
}

function fail(path: string, message: string, code: SnapshotErrorCode = "invalid"): never {
  throw new SnapshotError(code, path, message);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function isId(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}

/**
 * `next` must be above every minted id (`<prefix><n>`) so new ids never collide.
 */
function checkNext(next: unknown, ids: Iterable<string>, prefix: string, path: string) {
  let max = 0;
  for (const id of ids) {
    const m = new RegExp(`^${prefix}(\\d+)$`).exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  if (!Number.isInteger(next) || (next as number) <= max) {
    fail(path, `must be an integer above ${max}`);
  }
}

/**
 * Plain JSON for persistence. `tabLabels` (tab renames, spec m2-core-logic) is written as the
 * optional `tabLabels` field, only for tabs that are still open and only when there are any, so
 * a snapshot without renames is plain v1. The alternate workspace (`ctrl+^`) is the optional
 * `alternate` field, likewise only when there is one. A workspace that keeps a list of splits
 * writes it as `splits` and `shown` (docs/specs/multiple-splits.md decision 15), and `panes` as
 * an older Vimma reads it: the shown split, else the split shown last as a hidden view.
 */
export function toSnapshot(s: Workspaces, { tabLabels }: { tabLabels?: TabLabels } = {}) {
  const labels =
    tabLabels &&
    writeTabLabels(
      pruneTabLabels(
        tabLabels,
        s.workspaces.flatMap((w) => w.tabs),
      ),
    );
  return {
    schema: SCHEMA_VERSION,
    active: s.active,
    next: s.next,
    workspaces: s.workspaces.map((w) => {
      const own = w.splits === undefined ? null : splitsOf(w);
      const view = own?.splits.length ? olderView(own) : w.panes;
      // A hidden view (side-panel-unsplit decision 24): the snapshot keeps activeTab on the focused
      // pane's tab, so an older Vimma restores the split shown; `alone` is the tab shown alone.
      const alone =
        // Stryker disable next-line ConditionalExpression,LogicalOperator: a view that is not hidden holds activeTab, and a null activeTab is in no view
        view?.hidden && w.activeTab !== null && !hasTab(view, w.activeTab) ? w.activeTab : null;
      return {
        id: w.id,
        name: w.name,
        container: w.container,
        tabs: w.tabs.slice(),
        // Stryker disable next-line LogicalOperator: without alone, activeTab is the view's focused pane's tab
        activeTab: alone && view ? findTab(view.root, view.focus) : w.activeTab,
        panes: view && JSON.parse(JSON.stringify(view)),
        ...(alone ? { alone } : {}),
        ...(own ? { splits: JSON.parse(JSON.stringify(own.splits)), shown: own.shown } : {}),
      };
    }),
    ...(s.alternate !== undefined ? { alternate: s.alternate } : {}),
    ...(labels ? { tabLabels: labels } : {}),
  };
}

/**
 * The one tree an older Vimma reads from a list of splits: the shown split, else the split shown
 * last (else the first) as a hidden view, without its number.
 * @param own at least one split
 */
function olderView(own: Splits): Panes {
  const pick = own.splits.find((x) => x.number === (own.shown ?? own.last)) ?? own.splits[0]!;
  const tree: Record<string, unknown> = { ...pick };
  delete tree.number;
  if (own.shown === null) tree.hidden = true;
  return tree as unknown as Panes;
}

/**
 * Upgrades `raw` step by step to SCHEMA_VERSION; returns `raw` itself when it is current.
 * @returns its `schema` is SCHEMA_VERSION; nothing else is checked
 */
export function migrateSnapshot(
  raw: unknown,
  migrations: Readonly<Record<number, SnapshotMigration>> = SNAPSHOT_MIGRATIONS,
): Record<string, unknown> {
  let doc = raw;
  for (;;) {
    if (!isObject(doc)) return fail("", "a snapshot must be a JSON object");
    // Read as a number only after the integer check on the next line.
    const schema = doc.schema as number;
    if (!Number.isInteger(schema)) return fail("schema", "missing or not an integer");
    if (schema === SCHEMA_VERSION) return doc;
    const step = migrations[schema];
    // Stryker disable next-line EqualityOperator: SCHEMA_VERSION itself has returned already
    if (schema > SCHEMA_VERSION || !step) {
      return fail("schema", `schema ${schema} is not supported`, "unsupported-schema");
    }
    doc = step(doc);
    if (!isObject(doc) || doc.schema !== schema + 1) {
      return fail(
        "schema",
        `the migration from schema ${schema} did not produce ${schema + 1}`,
        "bad-migration",
      );
    }
  }
}

/**
 * Whether the host may overwrite the snapshot it found in a window's SessionStore value: false
 * only for one written by a newer vimma (schema above SCHEMA_VERSION), whose data this version
 * would silently drop. A missing (null) or unparseable value may be overwritten.
 * @param existing the value's text, its parsed JSON, or null when there is none
 */
export function canWrite(existing: unknown): boolean {
  let doc = existing;
  if (typeof existing === "string") {
    try {
      doc = JSON.parse(existing);
    } /* Stryker disable next-line BlockStatement: unparsed text is no object, so may be written */ catch {
      return true;
    }
  }
  const schema = isObject(doc) ? doc.schema : undefined;
  return !(Number.isInteger(schema) && (schema as number) > SCHEMA_VERSION);
}

function readNode(
  node: unknown,
  path: string,
  parent: { axis: string; share: number } | null,
  ctx: { panes: Set<string>; shown: Set<string>; tabs: Set<string> },
): PaneNode {
  if (!isObject(node)) return fail(path, "a pane node must be an object");
  if (node.type === "leaf") {
    if (!isId(node.pane) || ctx.panes.has(node.pane)) fail(`${path}.pane`, "missing or duplicate");
    if (!isId(node.tab) || !ctx.tabs.has(node.tab))
      fail(`${path}.tab`, "not a tab of this workspace");
    if (ctx.shown.has(node.tab)) fail(`${path}.tab`, "tab shown in two panes");
    ctx.panes.add(node.pane);
    ctx.shown.add(node.tab);
    return Object.freeze({ type: "leaf", pane: node.pane, tab: node.tab });
  }
  if (node.type !== "split") return fail(`${path}.type`, `must be "leaf" or "split"`);
  const axis = node.axis;
  if (axis !== "x" && axis !== "y") fail(`${path}.axis`, `must be "x" or "y"`);
  const { children, ratios } = node;
  if (!Array.isArray(children) || children.length < 2) {
    fail(`${path}.children`, "a split needs at least two children");
  }
  if (
    !Array.isArray(ratios) ||
    ratios.length !== children.length ||
    // Stryker disable next-line LogicalOperator,ConditionalExpression: Number.isFinite refuses a non-number by itself
    !ratios.every((r) => typeof r === "number" && Number.isFinite(r) && r > 0) ||
    // Stryker disable next-line EqualityOperator: a sum near 1 is off by a multiple of 2^-53, never 1e-6
    Math.abs(ratios.reduce((a, b) => a + b, 0) - 1) > 1e-6
  ) {
    fail(`${path}.ratios`, "one positive ratio per child, summing to 1");
  }
  // the model keeps a same-axis child split only when flattening would squeeze a pane too far
  if (
    parent &&
    parent.axis === axis &&
    ratios.every((r: number) => r * parent.share >= MIN_RATIO - 1e-9)
  ) {
    fail(`${path}.axis`, "same axis as the parent split");
  }
  const kids = children.map((c, i) =>
    readNode(c, `${path}.children[${i}]`, { axis, share: ratios[i] }, ctx),
  );
  return Object.freeze({
    type: "split",
    axis,
    children: Object.freeze(kids),
    ratios: Object.freeze(ratios.slice()),
  });
}

function readPanes(raw: unknown, path: string, tabs: Set<string>): Panes {
  if (!isObject(raw)) return fail(path, "must be an object or null");
  const ctx = { panes: new Set<string>(), shown: new Set<string>(), tabs };
  const root = readNode(raw.root, `${path}.root`, null, ctx);
  if (!ctx.panes.has(raw.focus as string)) fail(`${path}.focus`, "must name a pane");
  const mru = raw.mru;
  if (
    !Array.isArray(mru) ||
    mru.length !== ctx.panes.size ||
    new Set(mru).size !== mru.length ||
    !mru.every((p) => ctx.panes.has(p)) ||
    mru[0] !== raw.focus
  ) {
    fail(`${path}.mru`, "every pane once, most recently focused first, starting with focus");
  }
  if (raw.zoom !== null && !ctx.panes.has(raw.zoom as string))
    fail(`${path}.zoom`, "must be null or a pane");
  checkNext(raw.next, ctx.panes, "p", `${path}.next`);
  // Checked above: focus names a pane, zoom is null or one, next is an integer above them.
  return Object.freeze({
    root,
    focus: raw.focus as string,
    mru: Object.freeze(mru.slice()),
    zoom: raw.zoom as string | null,
    next: raw.next as number,
    // The last preset (tiling-layouts): optional, read leniently. An unknown name (a newer
    // vimma's preset) is dropped; cycling then starts from the first preset.
    ...(isLayoutName(raw.layout) ? { layout: raw.layout } : {}),
  });
}

/**
 * A workspace's `splits`, read leniently (docs/specs/multiple-splits.md decision 15): an entry
 * that is malformed, has fewer than two panes, a number outside 1 to MAX_SPLITS_LIMIT or one
 * already read, or a tab of an earlier entry is dropped, so a damaged snapshot never puts one tab
 * in two splits and never fails the restore. Not an array: no splits.
 * @param tabs the workspace's
 */
function readSplits(raw: unknown, path: string, tabs: Set<string>): readonly NumberedSplit[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const out: NumberedSplit[] = [];
  const taken = new Set();
  raw.forEach((entry, i) => {
    if (!isObject(entry)) return;
    const n = entry.number;
    // An integer once Number.isInteger passed.
    if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > MAX_SPLITS_LIMIT) return;
    if (out.some((x) => x.number === n)) return;
    let panes;
    try {
      // Stryker disable next-line StringLiteral: the path is only in errors the catch drops
      panes = readPanes(entry, `${path}[${i}]`, tabs);
    } catch (e) {
      // Stryker disable next-line ConditionalExpression: readPanes reports bad input through fail() only, so this is always a SnapshotError
      if (e instanceof SnapshotError) return;
      throw e;
    }
    if (panes.root.type !== "split") return;
    const tree = panes;
    const shown = [...tabs].filter((t) => hasTab(tree, t));
    if (shown.some((t) => taken.has(t))) return;
    for (const t of shown) taken.add(t);
    out.push(Object.freeze({ ...panes, number: n as number })); // checked above
  });
  return Object.freeze(out.sort((a, b) => a.number - b.number));
}

/**
 * Whether a tree shows `tabId` in one of its panes.
 */
function hasTab(panes: Panes, tabId: string | null) {
  const walk = (n: PaneNode): boolean =>
    n.type === "leaf" ? n.tab === tabId : n.children.some(walk);
  return walk(panes.root);
}

/**
 * Parses, migrates and validates a snapshot (object or JSON text), with its tab renames. The
 * workspace state is validated strictly (a broken value throws `SnapshotError`); the optional
 * `tabLabels` field is read leniently: stale or invalid entries are dropped with a warning, so one
 * bad label never fails a restore. The optional `alternate` is kept only when it names a workspace
 * other than `active`, else dropped.
 */
export function readSnapshot(
  input: unknown,
  { migrations }: { migrations?: Readonly<Record<number, SnapshotMigration>> } = {},
): { state: Workspaces; tabLabels: TabLabels; warnings: TabLabelWarning[] } {
  let raw = input;
  if (typeof input === "string") {
    try {
      raw = JSON.parse(input);
    } catch (e) {
      fail("", `not JSON: ${(e as Error).message}`, "bad-json");
    }
  }
  const doc = migrateSnapshot(raw, migrations);
  const list = doc.workspaces;
  if (!Array.isArray(list) || list.length === 0) {
    fail("workspaces", "need at least one workspace");
  }
  const ids = new Set<string>();
  const names = new Set();
  const containers = new Set();
  const allTabs = new Set<string>();
  const workspaces: WorkspaceState[] = list.map((w, k) => {
    const at = `workspaces[${k}]`;
    if (!isObject(w)) return fail(at, "must be an object");
    if (!isWorkspaceId(w.id) || ids.has(w.id)) fail(`${at}.id`, "missing, malformed or duplicate");
    if (typeof w.name !== "string" || !w.name || w.name !== w.name.trim() || names.has(w.name)) {
      fail(`${at}.name`, "empty, duplicate or with surrounding spaces");
    }
    if (!isId(w.container) || containers.has(w.container)) {
      fail(`${at}.container`, "empty or duplicate");
    }
    if (!Array.isArray(w.tabs)) fail(`${at}.tabs`, "must be an array");
    w.tabs.forEach((t: unknown, i) => {
      if (!isId(t) || allTabs.has(t)) fail(`${at}.tabs[${i}]`, "empty or already open");
      allTabs.add(t);
    });
    ids.add(w.id);
    names.add(w.name);
    containers.add(w.container);
    let panes: Panes | null = null;
    if (w.tabs.length === 0) {
      if (w.activeTab !== null) fail(`${at}.activeTab`, "must be null without tabs");
      if (w.panes !== null) fail(`${at}.panes`, "must be null without tabs");
    } else {
      if (!w.tabs.includes(w.activeTab)) fail(`${at}.activeTab`, "must be one of the tabs");
      if (w.panes === null) fail(`${at}.panes`, "a workspace with tabs needs a layout");
      panes = readPanes(w.panes, `${at}.panes`, new Set(w.tabs));
      if (findTab(panes.root, panes.focus) !== w.activeTab) {
        fail(`${at}.activeTab`, "must be the focused pane's tab");
      }
    }
    // A hidden view (side-panel-unsplit decision 24), read leniently: kept hidden only with a
    // split and an `alone` tab of the workspace outside it, else the split reads as shown.
    // Checked above: null without tabs, else one of them.
    let activeTab = w.activeTab as string | null;
    if (
      panes &&
      (w.panes as { hidden?: unknown }).hidden === true && // readPanes read it: an object
      panes.root.type === "split" &&
      // Stryker disable next-line ConditionalExpression: tabs holds strings only, so includes() refuses
      typeof w.alone === "string" &&
      w.tabs.includes(w.alone) &&
      !hasTab(panes, w.alone)
    ) {
      panes = Object.freeze({ ...panes, hidden: true });
      activeTab = w.alone;
    }
    // Several splits (multiple-splits decision 15). Which one shows, and which showed last, come
    // from activeTab and alone, the fields an older Vimma keeps up to date too, so a snapshot it
    // rewrote never names a shown split that is not on screen; `shown` is written for readers.
    let own: Partial<Splits> = {};
    if (w.splits !== undefined) {
      // Stryker disable next-line StringLiteral: readSplits drops a bad entry, so its path never shows
      const splits = readSplits(w.splits, `${at}.splits`, new Set(w.tabs));
      const of = (tab: unknown) => splits.find((x) => hasTab(x, String(tab)));
      const shown = of(activeTab)?.number ?? null;
      own = { splits, shown, last: shown ?? of(w.activeTab)?.number ?? null };
    }
    return Object.freeze({
      id: w.id,
      name: w.name,
      container: w.container,
      tabs: Object.freeze(w.tabs.slice()),
      activeTab,
      panes,
      ...own,
    });
  });
  if (!ids.has(doc.active as string)) fail("active", "must name a workspace");
  checkNext(doc.next, ids, "w", "next");
  const alternate =
    // Stryker disable next-line ConditionalExpression: ids holds strings only, so has() refuses a non-string
    typeof doc.alternate === "string" && doc.alternate !== doc.active && ids.has(doc.alternate)
      ? doc.alternate
      : undefined;
  const state = Object.freeze({
    workspaces: Object.freeze(workspaces),
    // Checked above: active names a workspace, next is an integer above every id.
    active: doc.active as string,
    next: doc.next as number,
    ...(alternate !== undefined ? { alternate } : {}),
  });
  const { labels, warnings } = readTabLabels(doc.tabLabels, allTabs);
  return { state, tabLabels: labels, warnings };
}

function findTab(node: PaneNode, pane: string): string | undefined {
  if (node.type === "leaf") return node.pane === pane ? node.tab : undefined;
  return node.children.map((c) => findTab(c, pane)).find((t) => t !== undefined);
}
