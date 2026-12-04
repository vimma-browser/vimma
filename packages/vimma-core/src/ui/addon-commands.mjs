/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The command picker (`addons.commands`, `:addoncommands`, `c` in the add-on picker;
 * docs/specs/keyboard-logins.md behaviour 11 and decision 11): which commands are listed, a row's
 * text, and which Vimma action a command's shortcut is taken by. The host reads each add-on's
 * declared commands (ExtensionShortcuts' `allCommands()`); nothing here knows Firefox, and
 * nothing here knows about logins or password managers (decision 13).
 */
import { isListedAddon } from "./addons.mjs";
import {
  BUTTON_COMMANDS,
  addonTargetText,
  parseAddonTarget,
  planAddonRun,
  shown,
  withoutControls,
} from "./addon-run.mjs";
import { formatKey } from "../keys/keys.mjs";
import { xulKeyChord } from "../keys/firefox-keys.mjs";

/** @import { AddonRecord } from "./addons.mjs" */

/**
 * One command as the host reads it from the add-on (ExtensionShortcuts.allCommands): the
 * manifest's, or the user's own shortcut from about:addons.
 * @typedef {{ name: string, description?: string | null, shortcut?: string | null }} DeclaredCommand
 */
/**
 * @typedef {object} CommandRecord
 * @property {string} addonId
 * @property {string} addon        the add-on's name
 * @property {string} name         the command's name in the manifest
 * @property {string} description  "" when the add-on gives none
 * @property {string} shortcut     "" when the add-on gives none
 */
/**
 * @typedef {object} CommandItem
 * @property {"command"} kind
 * @property {string} commandId   addonTargetText of the add-on and command: the row's id, which
 *   parseAddonTarget reads back (a button command as the button)
 * @property {string} addonId
 * @property {string} command
 * @property {string} display     the description, or the name when it has none (a button
 *   command's is about:addons' "Activate toolbar button")
 * @property {string} addon       the add-on's name
 * @property {string} shortcut    as the add-on declares it ("Ctrl+Shift+Y"), or ""
 * @property {string | null} takenBy  the Vimma action that has the shortcut's chord, or `prefix`
 *   or `leader` (shortcutTakenBy)
 * @property {boolean} active     never
 */

/**
 * The commands the picker may list: those of the add-ons the add-on picker lists (isListedAddon:
 * no system, built-in or hidden add-on, no theme) that are enabled, in each add-on's own order,
 * and only those the extension layer would run. Firefox takes any manifest command name, so a
 * page or sidebar action (addon-manager.md, Out of scope), a name over ADDON_COMMAND_MAX or one
 * with a control or format character gives a target parseAddonTarget refuses, and a row that
 * could only say so is left out.
 * @param {readonly AddonRecord[]} addons
 * @param {(addonId: string) => readonly DeclaredCommand[] | undefined} declared
 * @returns {CommandRecord[]}
 */
export function commandRecords(addons, declared) {
  return addons
    .filter((a) => isListedAddon(a) && a.enabled)
    .flatMap((a) =>
      (declared(a.id) ?? [])
        .filter((c) => "target" in parseAddonTarget(addonTargetText({ id: a.id, command: c.name })))
        .map((c) => ({
          addonId: a.id,
          addon: a.name,
          name: c.name,
          description: c.description ?? "",
          shortcut: c.shortcut ?? "",
        })),
    );
}

/**
 * Why `c` on a row of the add-on picker opens no command picker: the add-on is disabled or not
 * running, in the extension layer's own words, or declares no command the layer would run. The
 * add-on picker stays open, because an empty picker in its place would say less and lose the
 * user's place in the list.
 * @param {{ name: string, enabled: boolean, running: boolean }} addon
 * @returns {string}
 */
export function noCommandsText({ name, enabled, running }) {
  if (!enabled) {
    const state = { name, enabled, privateAllowed: true, commands: [] };
    const off = planAddonRun({ id: name, command: null }, state, { privateWindow: false });
    if ("refuse" in off) return off.refuse;
  }
  return running ? `${shown(name)} has no commands` : `${shown(name)} is not running`;
}

/**
 * What about:addons' shortcuts view calls a button command without a description
 * (toolkit/locales/en-US/toolkit/about/aboutAddons.ftl, shortcuts-browserAction2).
 */
const BUTTON_LABEL = "Activate toolbar button";

/**
 * The picker's rows: sorted by add-on name (case-insensitive, as the add-on picker), then id, and
 * within an add-on in its own order of commands (the sort is stable). The add-on's name, a
 * description and a shortcut are the add-on's own text, so a row carries them without controls
 * (withoutControls); a command's name has none (commandRecords).
 * @param {readonly CommandRecord[]} records
 * @param {{ taken: (shortcut: string) => string | null }} options
 * @returns {CommandItem[]}
 */
export function commandItems(records, { taken }) {
  /** @param {CommandRecord} r */
  const key = (r) => r.addon.toLocaleLowerCase();
  return [...records]
    .sort(
      (a, b) =>
        key(a).localeCompare(key(b)) ||
        (a.addonId < b.addonId ? -1 : a.addonId > b.addonId ? 1 : 0),
    )
    .map((r) => {
      const shortcut = withoutControls(r.shortcut);
      return Object.freeze({
        kind: /** @type {const} */ ("command"),
        commandId: addonTargetText({ id: r.addonId, command: r.name }),
        addonId: r.addonId,
        command: r.name,
        display:
          withoutControls(r.description) ||
          (BUTTON_COMMANDS.includes(r.name) ? BUTTON_LABEL : r.name),
        addon: withoutControls(r.addon),
        shortcut,
        takenBy: shortcut ? taken(shortcut) : null,
        active: false,
      });
    });
}

/**
 * The row's right-hand cell: the shortcut, then `key taken by Vimma: <action>` when taken.
 * @param {CommandItem} item
 */
export function commandRowText(item) {
  return [
    ...(item.shortcut ? [item.shortcut] : []),
    ...(item.takenBy ? [`key taken by Vimma: ${item.takenBy}`] : []),
  ].join(" · ");
}

/** A manifest's named keys that are a character (ShortcutUtils.validate's BASIC_KEYS). */
/** @type {Readonly<Record<string, string>>} */
const SHORTCUT_CHARS = Object.freeze({ Comma: ",", Period: "." });

/**
 * ShortcutUtils.chromeModifierKeyMap (toolkit/modules/ShortcutUtils.sys.mjs): `Ctrl` and
 * `Command` are both accel, cmd on macOS and ctrl elsewhere; `MacCtrl` is ctrl.
 * @type {Readonly<Record<string, string>>}
 */
const SHORTCUT_MODIFIERS = Object.freeze({
  Alt: "alt",
  Command: "accel",
  Ctrl: "accel",
  MacCtrl: "control",
  Shift: "shift",
});

/**
 * The chord Firefox's `<key>` for a manifest shortcut answers to, in Vimma's notation, or null
 * (a media key, F13 and up, or text that is no shortcut). It builds the element's attributes as
 * ExtensionShortcuts.buildKeyFromShortcut does and reads them as Firefox's own keys are read
 * (xulKeyChord), so a shifted digit is its symbol, as in Vimma's notation.
 * @param {string} shortcut
 * @param {{ mac?: boolean }} [options]
 * @returns {string | null}
 */
function shortcutChord(shortcut, { mac = false } = {}) {
  const parts = shortcut.split("+").map((p) => p.trim());
  const key = /** @type {string} */ (parts.pop());
  /** @type {string[]} */
  const modifiers = [];
  for (const p of parts) {
    if (!Object.hasOwn(SHORTCUT_MODIFIERS, p)) return null;
    modifiers.push(/** @type {string} */ (SHORTCUT_MODIFIERS[p]));
  }
  const char = Object.hasOwn(SHORTCUT_CHARS, key)
    ? SHORTCUT_CHARS[key]
    : /^[A-Z0-9]$/.test(key)
      ? key
      : null;
  const el = char
    ? { key: char, modifiers: modifiers.join(",") }
    : {
        keycode: `VK${key.replace(/([A-Z])/g, "_$&").toUpperCase()}`,
        modifiers: modifiers.join(","),
      };
  return xulKeyChord(el, { mac });
}

/**
 * What takes the shortcut's chord as its first key outside the prefix: the action's name,
 * `prefix` for the prefix itself, or `leader` when the chord is the leader that some binding
 * starts with (keysOutsidePrefix files it under that binding's action). Null when nothing does.
 * Vimma keeps such a chord (keyboard-logins decision 11): the picker marks the command and
 * still runs it. Firefox's keysets of add-ons are never turned off by `[firefox] disable`, so
 * these are all the chords Vimma takes from an add-on.
 * @param {string} shortcut  as the add-on declares it ("Ctrl+Shift+Y")
 * @param {{ prefix: import("../keys/keys.mjs").Chord, leader: import("../keys/keys.mjs").Chord,
 *   keysOutsidePrefix: () => Map<string, string> }} keymap
 * @param {{ mac?: boolean }} [options]
 * @returns {string | null}
 */
export function shortcutTakenBy(shortcut, keymap, { mac = false } = {}) {
  const chord = shortcut ? shortcutChord(shortcut, { mac }) : null;
  if (!chord) return null;
  if (chord === formatKey(keymap.prefix)) return "prefix";
  const name = keymap.keysOutsidePrefix().get(chord) ?? null;
  return name && chord === formatKey(keymap.leader) ? "leader" : name;
}
