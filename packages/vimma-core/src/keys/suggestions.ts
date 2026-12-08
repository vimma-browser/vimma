/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * ctrl+n and ctrl+p in a page's suggestion list (docs/specs/page-suggestions.md). The content
 * actor describes the focused field as plain data; these decide whether a list is open and which
 * arrow key the parent presses.
 */

/** An element a field's `aria-controls` or `aria-owns` names. */
export interface PopupSnapshot {
  role: string;
  /** it has a layout box */
  rendered: boolean;
  /** checkVisibility() */
  visible: boolean;
  /** it holds a `role="option"` */
  hasOption: boolean;
}

export interface FieldSnapshot {
  role: string;
  /** the `aria-expanded` attribute, or "" */
  expanded: string;
  /** the elements its aria-controls and aria-owns name */
  popups: PopupSnapshot[];
}

export interface SuggestionSnapshot {
  /** the focused element */
  focused: FieldSnapshot | null;
  /** its nearest `role="combobox"` ancestor */
  combobox: FieldSnapshot | null;
  /** the frame's AutoComplete actor has its popup open */
  autocompletePopup: boolean;
}

export type SuggestionAction = "page.suggestion_next" | "page.suggestion_prev";

/** The two action ids, page-first in insert mode (decision 3). */
export const SUGGESTION_ACTIONS = Object.freeze(
  new Set<SuggestionAction>(["page.suggestion_next", "page.suggestion_prev"]),
);

const shown = (p: PopupSnapshot) => p.rendered && p.visible;

/**
 * An expanded combobox. Its popup's role is not checked: the combobox pattern defines ArrowDown
 * for every popup kind. A named popup must show, because sites often leave aria-expanded="true"
 * on a field whose list they hid.
 */
function expandedCombobox(f: FieldSnapshot | null) {
  if (!f || f.role !== "combobox" || f.expanded !== "true") return false;
  return f.popups.length === 0 || f.popups.some(shown);
}

/**
 * Whether the focused field's suggestion list is open (decision 4).
 */
export function suggestionListOpen(s: SuggestionSnapshot) {
  if (s.autocompletePopup) return true;
  if (expandedCombobox(s.focused) || expandedCombobox(s.combobox)) return true;
  // A field that says it is collapsed is, whatever its listbox shows.
  if (!s.focused || s.focused.expanded === "false") return false;
  return s.focused.popups.some((p) => p.role === "listbox" && p.hasOption && shown(p));
}

/**
 * What a suggestion key does: press an arrow key in the field, or fall back to the chord's
 * `[keys]` binding (decision 6).
 */
export function suggestionStep(
  actionId: string,
  listOpen: boolean,
): { kind: "press"; key: "ArrowDown" | "ArrowUp" } | { kind: "fallback" } {
  if (!listOpen) return { kind: "fallback" };
  return { kind: "press", key: actionId === "page.suggestion_prev" ? "ArrowUp" : "ArrowDown" };
}
