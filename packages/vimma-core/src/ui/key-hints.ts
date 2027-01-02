/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The key hints of the panels and the help overlay, built from the keymap in force
 * (docs/specs/unbind-all.md behaviour 11): each names the user's keys, and a part whose action
 * has no key in that mode is left out, so that no hint names a default key that no longer works.
 */
import type { Keymap, KeymapTarget } from "../keys/keymap.ts";
import { resolveActionName } from "../keys/actions.ts";
import { commandNamed, type Candidate } from "../keys/cmdline.ts";

/** The names the footers have always given these keys; keysFor writes them in lower case. */
const SHOWN: Readonly<Record<string, string>> = Object.freeze({
  esc: "Esc",
  enter: "Enter",
  tab: "Tab",
});

/** A key as the panels' texts name it: Enter, Esc and Tab capitalised. */
export function shownKey(key: string): string {
  return SHOWN[key] ?? key;
}

/**
 * One part of a hint with each `{action}` replaced by that action's first key in `mode`, or
 * `{action:2}` by its first two joined with "or"; null when one of them has no key there.
 */
function part(keymap: Keymap, mode: KeymapTarget, template: string): string | null {
  let missing = false;
  const text = template.replace(/\{([a-z_]+)(?::(\d))?\}/g, (_, name: string, n?: string) => {
    const keys = keymap.keysIn(name, mode).slice(0, n ? Number(n) : 1);
    if (!keys.length) missing = true;
    return keys.map((k) => SHOWN[k] ?? k).join(" or ");
  });
  return missing ? null : text;
}

/**
 * The parts of a hint that have their keys, joined with ` · `: each part names one key, or a
 * pair such as j/k, with what it does, and the panels wrap the footer only between parts.
 */
function hint(keymap: Keymap, mode: KeymapTarget, parts: readonly string[]): string {
  return parts
    .map((p) => part(keymap, mode, p))
    .filter((p) => p !== null)
    .join(" · ");
}

/** The side panel's footer (docs/specs/side-panel.md). */
export function sidePanelHint(keymap: Keymap): string {
  return hint(keymap, "panel", [
    "{panel_down}/{panel_up} move, 4{panel_down}",
    "{panel_first} {panel_last} 12{panel_last} jump",
    "{panel_open} or 4 {panel_open} go",
    "{panel_mark} mark, {panel_open} splits or unsplits",
    "{panel_visual} mark range",
    "{panel_close_tab} close tab",
    "{panel_move_tab} move tab",
    "{panel_close} close",
  ]);
}

/** The bookmarks panel's footer (docs/specs/bookmarks.md), which shares panel mode. */
export function bookmarksPanelHint(keymap: Keymap): string {
  return hint(keymap, "panel", [
    "{panel_down}/{panel_up} move, 4{panel_down}",
    "{panel_first} {panel_last} jump",
    "{bookmarks_collapse}/{bookmarks_expand} fold",
    "{panel_open} open",
    "{panel_mark} mark, {panel_open} or {bookmarks_open_tab} opens the marked",
    "{panel_visual} mark range",
    "{bookmarks_open_tab} new tab",
    "{bookmarks_workspace} open in a workspace",
    "{bookmarks_vsplit} split right",
    "{bookmarks_hsplit} split below",
    "{bookmarks_add} add page",
    "{bookmarks_folder} add folder",
    "{bookmarks_rename} rename",
    "{panel_move_tab} move to folder",
    "{bookmarks_delete} delete",
    "{bookmarks_yank} copy URL",
    "{bookmarks_filter} filter",
    "{panel_close} close",
  ]);
}

/** The PDF outline's footer (docs/specs/pdf-mode.md decision 10), in index mode. */
export function outlineHint(keymap: Keymap): string {
  return hint(keymap, "index", [
    "{index_down}/{index_up} move",
    "{index_first} {index_last} jump",
    "{index_collapse}/{index_expand} fold",
    "{index_collapse_subtree}/{index_expand_subtree} fold subtree",
    "{index_collapse_all}/{index_expand_all} fold all",
    "{index_follow} go",
    "{index_filter} filter",
    "{index_close:2} close",
  ]);
}

/**
 * The side panel's header: the keys that cycle to the workspace before and after, or nothing
 * when neither has a key in panel mode.
 */
export function workspaceNeighbours(keymap: Keymap, previous: string, next: string): string {
  const prev = keymap.keysIn("previous_workspace", "panel")[0];
  const after = keymap.keysIn("next_workspace", "panel")[0];
  return [prev && `${prev} ${previous}`, after && `${after} ${next}`].filter(Boolean).join(" · ");
}

/** The help overlay's filter placeholder. */
export function helpPlaceholder(keymap: Keymap): string {
  return [
    part(keymap, "help", "{help_filter} to filter"),
    part(keymap, "help", "{help_close} to close"),
  ]
    .filter((p) => p !== null)
    .join(", ");
}

/**
 * The help overlay's line for a filter that matches nothing: it points at the command line's
 * completion, where the commands without a key are, when keys reach it. Tab completes in the
 * command line whatever is bound.
 */
export function helpEmptyText(keymap: Keymap, query: string): string {
  const matches = `No binding matches "${query.trim()}"`;
  const close = keymap.keysIn("help_close", "help")[0];
  const line = keymap.keysIn("command_line", "normal")[0];
  if (!close || !line) return matches;
  return `${matches} · commands: ${SHOWN[close] ?? close}, then ${line} and Tab`;
}

/** How the add-on notices name the add-on picker: its key, else `:addons`. */
export function addonsHow(keymap: Keymap): string {
  return keymap.howToRun("addon_picker") ?? ":addons";
}

/** How many keys a completion row names: the list stays one line a row. */
const ROW_KEYS = 3;

/**
 * The keys of a `:` completion candidate in normal mode, where the line opens (#2858): the keys
 * of the action a command runs without an argument, or of an action name, then the `:` bindings
 * of the command itself. None for an argument, for a command that needs one, and for one that
 * runs its action with fixed text (`:about`), whose action's keys do something else.
 */
export function candidateKeys(keymap: Keymap, c: Candidate): string[] {
  if (c.kind === "argument") return [];
  const word = c.label ?? c.value;
  if (c.kind === "action") return keymap.keysIn(word, "normal").slice(0, ROW_KEYS);
  const def = commandNamed(word);
  if (def && (def.argument === "required" || def.text !== undefined)) return [];
  // Stryker disable next-line OptionalChaining: every command's action resolves by its id
  // (key-hints-edges.test.ts)
  const name = def && resolveActionName(def.action)?.name;
  const keys = name ? keymap.keysIn(name, "normal") : [];
  // A `:` binding is named by its line as written: `:q` and `:quit` run the one command. A
  // [commands] name is no command of Vimma's: only its `:` bindings count.
  for (const w of def ? [def.name, ...def.aliases] : [word]) {
    keys.push(...keymap.keysIn(`:${w}`, "normal"));
  }
  return keys.slice(0, ROW_KEYS);
}
