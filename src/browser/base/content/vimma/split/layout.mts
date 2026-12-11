/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The geometry half of split panes (docs/specs/m4-split-panes.md sub-spec 2, ADR-013): puts
// Firefox's split-view panels at core layout() rectangles through split.css. Knows nothing of the
// pane tree; PaneView.mts decides the rectangles.

const STYLESHEET = "chrome://browser/skin/vimma/split.css";
export const PANES_ATTR = "vimma-panes";
export const ZOOMED_AWAY_ATTR = "vimma-zoomed-away";
const PROPS = [
  ["--vimma-pane-x", "x"],
  ["--vimma-pane-y", "y"],
  ["--vimma-pane-w", "width"],
  ["--vimma-pane-h", "height"],
] as const;
const EDGES = ["--vimma-pane-il", "--vimma-pane-it", "--vimma-pane-ir", "--vimma-pane-ib"];

export type Rect = { x: number; y: number; width: number; height: number };
export type PanelTab = { linkedPanel: string };

/** Windows the sheet is loaded into (loading it twice throws). */
const styled = new WeakSet<BrowserWindow>();

/** Loads split.css into a window once; it also hides Firefox's own split-view UI. */
export function loadSheet(win: BrowserWindow) {
  if (styled.has(win)) return;
  win.windowUtils.loadSheetUsingURIString(STYLESHEET, win.windowUtils.AUTHOR_SHEET);
  styled.add(win);
}

/** The content area panes are laid out in: #tabbrowser-tabpanels, as an integer rect at 0,0. */
export function contentArea(win: BrowserWindow): Rect {
  const el = win.document.getElementById("tabbrowser-tabpanels") as Element;
  const r = el.getBoundingClientRect();
  return { x: 0, y: 0, width: Math.round(r.width), height: Math.round(r.height) };
}

/**
 * Positions each tab's panel at its rectangle, in CSS px relative to #tabbrowser-tabpanels.
 * Edges inside `area` get half the pane gap each (split.css). Panels of tabs not in `rects` keep
 * their last position. `area` defaults to the bounding box of `rects`.
 */
export function applyLayout(
  win: BrowserWindow,
  rects: Map<PanelTab, Rect>,
  area: Rect = boundingBox([...rects.values()]),
) {
  loadSheet(win);
  const doc = win.document;
  doc.getElementById("tabbrowser-tabpanels")?.toggleAttribute(PANES_ATTR, true);
  const right = area.x + area.width;
  const bottom = area.y + area.height;
  for (const [tab, rect] of rects) {
    const panel = doc.getElementById(tab.linkedPanel) as HTMLElement | null;
    if (!panel) continue;
    for (const [prop, key] of PROPS) panel.style.setProperty(prop, `${rect[key]}px`);
    const interior = [
      rect.x > area.x,
      rect.y > area.y,
      rect.x + rect.width < right,
      rect.y + rect.height < bottom,
    ];
    EDGES.forEach((prop, i) => panel.style.setProperty(prop, interior[i] ? "1" : "0"));
  }
}

function boundingBox(rects: Rect[]): Rect {
  if (!rects.length) return { x: 0, y: 0, width: 0, height: 0 };
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  const width = Math.max(...rects.map((r) => r.x + r.width)) - x;
  const height = Math.max(...rects.map((r) => r.y + r.height)) - y;
  return { x, y, width, height };
}

/** Hides a tab's panel visually (zoomed away: no paint, no hit, frame and scroll kept) or shows it. */
export function setHidden(win: BrowserWindow, tab: PanelTab, hidden: boolean) {
  win.document.getElementById(tab.linkedPanel)?.toggleAttribute(ZOOMED_AWAY_ATTR, hidden);
}

/** Whether a tab's panel is hidden visually by setHidden. */
export function isHidden(win: BrowserWindow, tab: PanelTab) {
  return !!win.document.getElementById(tab.linkedPanel)?.hasAttribute(ZOOMED_AWAY_ATTR);
}

/**
 * Removes our attribute and custom properties from the given tabs' panels; `all` also takes the
 * attribute off #tabbrowser-tabpanels (no split left).
 */
export function clearLayout(
  win: BrowserWindow,
  tabs: PanelTab[],
  { all = true }: { all?: boolean } = {},
) {
  const doc = win.document;
  if (all) doc.getElementById("tabbrowser-tabpanels")?.removeAttribute(PANES_ATTR);
  for (const tab of tabs) {
    const panel = doc.getElementById(tab.linkedPanel) as HTMLElement | null;
    if (!panel) continue;
    panel.removeAttribute(ZOOMED_AWAY_ATTR);
    for (const [prop] of PROPS) panel.style.removeProperty(prop);
    for (const prop of EDGES) panel.style.removeProperty(prop);
  }
}
