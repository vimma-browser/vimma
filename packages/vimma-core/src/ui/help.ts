/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The binding table behind `prefix+?`, `:map` and docs/bindings.md. Rendered from the same
 * compiled keymap the dispatcher uses, so help cannot drift from behaviour.
 */
import { ACTIONS, isRunnable } from "../keys/actions.ts";
import { displayChordText, displayKey, formatKey, parseBinding, parseKey } from "../keys/keys.ts";
import { MODES, isMode } from "../keys/modes.ts";
import { ADDONS_GROUP } from "../keys/keymap.ts";

import type { Keymap } from "../keys/keymap.ts";
import type { Chord } from "../keys/keys.ts";
export type BindingRow = {
  id: string;
  name: string;
  group: string;
  description: string;
  /** the keys a user presses (keymap.keysFor), not config notation */
  bindings: string[];
  overridden: boolean;
  /** false greys the row out (see isRunnable) */
  runnable: boolean;
};

/** The overlay group of the Firefox keys `[firefox] enable` keeps on. */
export const FIREFOX_ON_GROUP = "Firefox (on in config.toml)";

type BindingTableOptions = {
  /** action ids the host implements; undefined marks every row runnable (isRunnable's default) */
  runnable?: ReadonlySet<string>;
  /** the window's Firefox keys that are on, from the host, last (firefox-keys.md decision 9) */
  firefox?: readonly { chord: string; id: string; label: string }[];
};

export function bindingTable(
  keymap: Keymap,
  { runnable, firefox = [] }: BindingTableOptions = {},
): BindingRow[] {
  const commands: BindingRow[] = keymap.commands().map((c) => ({
    id: "cmdline.run",
    name: c.name,
    group: "Commands",
    description: c.line,
    bindings: c.bindings,
    overridden: false,
    runnable: isRunnable("cmdline.run", runnable),
  }));
  const on: BindingRow[] = firefox.map((k) => ({
    id: k.id,
    name: k.id,
    group: FIREFOX_ON_GROUP,
    description: k.label,
    bindings: [displayChordText(k.chord, keymap)],
    overridden: false,
    runnable: true,
  }));
  const actions = actionRows(keymap, runnable);
  // docs/specs/keyboard-logins.md behaviour 12: the [addons.keys] bindings close the Add-ons
  // group, so it stays one group.
  const addons: BindingRow[] = keymap.addonKeys().map((k) => ({
    id: "addons.run",
    name: k.name,
    group: ADDONS_GROUP,
    description: k.description,
    bindings: k.bindings,
    overridden: false,
    runnable: isRunnable("addons.run", runnable),
  }));
  let end = actions.length;
  // Stryker disable next-line OptionalChaining: end > 0 keeps the index within the list
  while (end > 0 && actions[end - 1]?.group !== ADDONS_GROUP) end--;
  actions.splice(end, 0, ...addons);
  return [...actions, ...commands, ...on];
}

/** The last of the numbered tab keys, whose row says how to reach the tabs after it. */
const LAST_NUMBERED_TAB = "select_tab_9";

/**
 * How to reach tab 10 and above (issue #1302), from the live keymap: `{N}` before a key of
 * `next_tab` that is one bare sequence (`gt`), where a count applies, and `:tab N`, which works
 * whatever the keys are.
 */
function beyondNine(keymap: Keymap) {
  const key = keymap.keysFor("next_tab").find((k) => !k.includes("+") && !k.includes(" "));
  return `tab 10 and above: ${key ? `{N}${key} or ` : ""}:tab N`;
}

/** What follows a default key that stayed as a way out under `[unbind] all` (behaviour 10). */
export const KEPT_MARK = " (kept)";

/**
 * The line under the key legend when `[unbind]` switched default keys off
 * (docs/specs/unbind-all.md behaviour 10), or null: the user reads the list as their own keymap.
 */
export function defaultsOffText(keymap: Keymap): string | null {
  const off = keymap.defaultsOff();
  if (off === null) return null;
  if (off === "all") return "default keys are off ([unbind] all)";
  const modes = off.filter((m) => m !== "pdf").map((m) => m);
  const names = modes.length ? [`${listText(modes)} mode`] : [];
  if (off.includes("pdf")) names.push("the PDF viewer");
  return `default keys are off in ${names.join(" and ")} ([unbind])`;
}

/** `a`, `a and b`, `a, b and c`. */
function listText(items: string[]) {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

function actionRows(keymap: Keymap, runnable: ReadonlySet<string> | undefined): BindingRow[] {
  const beyond = beyondNine(keymap);
  return ACTIONS.map((a) => {
    const kept = new Set(keymap.keptKeys(a.name));
    return {
      id: a.id,
      name: a.name,
      group: a.group,
      description: a.name === LAST_NUMBERED_TAB ? `${a.description}; ${beyond}` : a.description,
      bindings: keymap.keysFor(a.name).map((k) => (kept.has(k) ? `${k}${KEPT_MARK}` : k)),
      overridden: keymap.isOverridden(a.name),
      runnable: isRunnable(a.id, runnable),
    };
  });
}

/** One line naming the keys `prefix` and `leader` stand for, to head a listing. */
export function keyLegend(keymap: Keymap): string {
  return keymap.legend();
}

export type JsonKey = {
  /** as pressed, e.g. `ctrl+b shift+t` */
  keys: string;
  /** `keys` split on spaces: `["ctrl+b", "shift+t"]`; `gt` stays one */
  chords: string[];
  /** only on a binding limited to one mode (`esc [help]`) */
  mode?: string;
};
export type JsonAction = {
  /** the config.toml and `:` command name */
  name: string;
  description: string;
  /** empty when the action has no default key */
  keys: JsonKey[];
};
export type BindingsJson = {
  /** bumped only when the shape changes */
  version: 1;
  generated: string;
  prefix: string;
  legend: string;
  modes: string[];
  groups: { name: string; actions: JsonAction[] }[];
};

/**
 * docs/bindings.json, the machine-readable twin of docs/bindings.md that vimma.dev mirrors
 * (docs/specs/site-keys-mirror.md). Built from bindingTable, so groups and actions keep the
 * overlay's order and keys cannot disagree with it. Used by tools/gen-docs.ts, which writes it.
 */
export function bindingsJson(keymap: Keymap): BindingsJson {
  const groups: BindingsJson["groups"] = [];
  for (const r of bindingTable(keymap)) {
    let group = groups.at(-1);
    if (group?.name !== r.group) {
      group = { name: r.group, actions: [] };
      groups.push(group);
    }
    const keys = r.bindings.map((text) => {
      const m = / \[([a-z]+)\]$/.exec(text);
      const mode = m?.[1] && (isMode(m[1]) || m[1] === "pdf") ? m[1] : undefined;
      const pressed = mode ? text.slice(0, -` [${mode}]`.length) : text;
      const key: JsonKey = { keys: pressed, chords: pressed.split(" ") };
      if (mode) key.mode = mode;
      return key;
    });
    group.actions.push({ name: r.name, description: r.description, keys });
  }
  return {
    version: 1,
    generated:
      "Generated from packages/vimma-core/src/keys/actions.ts and config/defaults.ts by npm run gen-docs; do not edit.",
    prefix: displayKey(keymap.prefix, keymap),
    legend: keyLegend(keymap),
    // The PDF viewer's context tags its bindings as a mode does (docs/specs/pdf-mode.md).
    modes: [...MODES, "pdf"],
    groups,
  };
}

/**
 * What starts a filter that lists only the rows bound to a key (docs/specs/m0-help-overlay.md,
 * "Looking a key up"). A word with a colon, as a search field writes one (`site:`), because no
 * key is written that way, while a one-character mark such as `'` is a key of its own (the PDF
 * viewer's marks).
 */
export const KEY_FILTER_MARK = "key:";

/** A row bound to the key the filter names, with those of its bindings, mode tags kept. */
export type KeyMatch = { row: BindingRow; keys: string[] };

export type BindingSearch = {
  /** the filter starts with KEY_FILTER_MARK: rows that only mention the key are left out */
  keyOnly: boolean;
  /** the rows bound to exactly the key the filter names, in table order */
  exact: KeyMatch[];
  /** the other rows whose name, description or keys hold the text, in table order */
  others: BindingRow[];
};

/** The prefix and leader `prefix+` and `<leader>` in a filter stand for: the keymap's. */
type KeyNames = { prefix: Chord; leader: Chord };

const DEFAULT_KEY_NAMES: KeyNames = { prefix: parseKey("ctrl+b"), leader: parseKey("space") };

/**
 * A key or key sequence in any notation the overlay or config.toml writes (`p`, `gg`,
 * `ctrl+b c`, `prefix+c`, `<C-d>`, `space n`, `cmd+t`) as one canonical text, or null when the
 * text is no key. Case counts: `P` is shift+p.
 */
function keySequence(text: string, { prefix, leader }: KeyNames): string | null {
  try {
    const chords = parseBinding(text).map((el) =>
      "special" in el ? (el.special === "prefix" ? prefix : leader) : el,
    );
    return chords.map(formatKey).join(" ");
  } catch {
    return null;
  }
}

/**
 * A word that is the name of one key (`tab`, `esc`, `home`, `f1`): looked up as a key only
 * under `key:`, because as plain text it is far more often the word, and `/tab` should list the
 * tab actions first, not the rows bound to the Tab key.
 */
function namedKeyWord(text: string, keys: KeyNames): boolean {
  return /^[a-z0-9]{2,}$/i.test(text) && keySequence(text, keys)?.split(" ").length === 1;
}

/** A row's binding as it is pressed: without its mode tag (`v [visual]`) and `(kept)` mark. */
function pressedKeys(binding: string): string {
  const unkept = binding.endsWith(KEPT_MARK) ? binding.slice(0, -KEPT_MARK.length) : binding;
  return unkept.replace(/ \[[a-z]+\]$/, "");
}

/**
 * The overlay's filter. Text matches name, description and keys, case-insensitively; when the
 * text is also a key, the rows bound to exactly that key come first, so `p` finds
 * open_clipboard before every description with a p in it. `key:p` lists only those rows.
 * @param keys  the keymap, whose prefix and leader `prefix+c` and `<leader>n` stand for
 */
export function searchBindings(
  rows: BindingRow[],
  query: string,
  keys: KeyNames = DEFAULT_KEY_NAMES,
): BindingSearch {
  const trimmed = query.trim();
  const keyOnly = trimmed.toLowerCase().startsWith(KEY_FILTER_MARK);
  const text = keyOnly ? trimmed.slice(KEY_FILTER_MARK.length).trim() : trimmed;
  // `key:` alone is a filter still being typed: it hides nothing until the key comes.
  if (!text) return { keyOnly: false, exact: [], others: rows };
  const key = keyOnly || !namedKeyWord(text, keys) ? keySequence(text, keys) : null;
  const exact: KeyMatch[] = [];
  const others: BindingRow[] = [];
  const q = text.toLowerCase();
  for (const row of rows) {
    const bound = key ? row.bindings.filter((b) => keySequence(pressedKeys(b), keys) === key) : [];
    if (bound.length) exact.push({ row, keys: bound });
    else if (
      !keyOnly &&
      [row.name, row.description, ...row.bindings].some((s) => s.toLowerCase().includes(q))
    ) {
      others.push(row);
    }
  }
  return { keyOnly, exact, others };
}

/** searchBindings' rows in the order the overlay shows them: the key's own rows first. */
export function filterBindings(rows: BindingRow[], query: string, keys?: KeyNames): BindingRow[] {
  const found = searchBindings(rows, query, keys);
  return [...found.exact.map((m) => m.row), ...found.others];
}

/**
 * Plain-text table grouped by action group. `*` marks user overrides. Read by help.test.ts: its
 * snapshot is the help snapshot a keymap change updates.
 */
export function renderHelpText(rows: BindingRow[]): string {
  const nameW = Math.max(...rows.map((r) => r.name.length));
  const keysW = Math.max(...rows.map((r) => r.bindings.join(", ").length));
  const out: string[] = [];
  let group = "";
  for (const r of rows) {
    if (r.group !== group) {
      if (group) out.push("");
      out.push(r.group);
      group = r.group;
    }
    const keys = r.bindings.length ? r.bindings.join(", ") : "(unbound)";
    out.push(
      `${r.overridden ? "*" : " "} ${r.name.padEnd(nameW)}  ${keys.padEnd(keysW)}  ${r.description}`.trimEnd(),
    );
  }
  return out.join("\n") + "\n";
}
