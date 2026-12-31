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
import { isListedAddon } from "./addons.ts";
import {
  BUTTON_COMMANDS,
  addonLabel,
  addonTargetText,
  parseAddonTarget,
  planAddonRun,
  shown,
  withoutControls,
} from "./addon-run.ts";
import { formatKey } from "../keys/keys.ts";
import { xulKeyChord } from "../keys/firefox-keys.ts";

import type { AddonRecord } from "./addons.ts";
import type { Chord } from "../keys/keys.ts";

/**
 * One command as the host reads it from the add-on (ExtensionShortcuts.allCommands): the
 * manifest's, or the user's own shortcut from about:addons.
 */
export type DeclaredCommand = {
  name: string;
  description?: string | null;
  shortcut?: string | null;
};
export type CommandRecord = {
  addonId: string;
  /** the add-on's name */
  addon: string;
  /** the command's name in the manifest */
  name: string;
  /** "" when the add-on gives none */
  description: string;
  /** "" when the add-on gives none */
  shortcut: string;
};
export type CommandItem = {
  kind: "command";
  /**
   * addonTargetText of the add-on and command: the row's id, which parseAddonTarget reads back (a
   * button command as the button)
   */
  commandId: string;
  addonId: string;
  command: string;
  /**
   * the description, or the name when it has none (a button command's is about:addons' "Activate
   * toolbar button")
   */
  display: string;
  /** the add-on's name */
  addon: string;
  /** as the add-on declares it ("Ctrl+Shift+Y"), or "" */
  shortcut: string;
  /** the Vimma action that has the shortcut's chord, or `prefix` or `leader` (shortcutTakenBy) */
  takenBy: string | null;
  /** never */
  active: boolean;
};

/**
 * The commands the picker may list: those of the add-ons the add-on picker lists (isListedAddon:
 * no system, built-in or hidden add-on, no theme) that are enabled, in each add-on's own order,
 * and only those the extension layer would run. Firefox takes any manifest command name, so a
 * page or sidebar action (addon-manager.md, Out of scope), a name over ADDON_COMMAND_MAX or one
 * with a control or format character gives a target parseAddonTarget refuses, and a row that
 * could only say so is left out.
 */
export function commandRecords(
  addons: readonly AddonRecord[],
  declared: (addonId: string) => readonly DeclaredCommand[] | undefined,
): CommandRecord[] {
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
 * user's place in the list. An add-on whose name shows as nothing (only controls) is named by its
 * id, as planAddonRun names it, and as "This add-on" when the id shows as nothing too.
 */
export function noCommandsText({
  name,
  id,
  enabled,
  running,
  picker,
}: {
  name: string;
  id: string;
  enabled: boolean;
  running: boolean;
  /** how the user opens the add-on picker, key-hints' addonsHow */
  picker: string;
}): string {
  const subject = shown(name) || shown(id) || "This add-on";
  if (!enabled) {
    // Stryker disable next-line ArrayDeclaration,BooleanLiteral: a disabled add-on is refused before its permission or commands are read
    const state = { name: subject, enabled, privateAllowed: true, commands: [] };
    // Stryker disable next-line BooleanLiteral: a disabled add-on is refused before the window is read
    const off = planAddonRun({ id: subject, command: null }, state, {
      privateWindow: false,
      picker,
    });
    if ("refuse" in off) return off.refuse;
  }
  return running ? `${subject} has no commands` : `${subject} is not running`;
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
 * (withoutControls, addonLabel); a command's name has none (commandRecords).
 */
export function commandItems(
  records: readonly CommandRecord[],
  { taken }: { taken: (shortcut: string) => string | null },
): CommandItem[] {
  const key = (r: CommandRecord) => addonLabel(r.addon, r.addonId).toLocaleLowerCase();
  return [...records]
    .sort(
      (a, b) =>
        key(a).localeCompare(key(b)) ||
        (a.addonId < b.addonId ? -1 : a.addonId > b.addonId ? 1 : 0),
    )
    .map((r) => {
      const shortcut = withoutControls(r.shortcut);
      return Object.freeze({
        kind: "command",
        commandId: addonTargetText({ id: r.addonId, command: r.name }),
        addonId: r.addonId,
        command: r.name,
        display:
          withoutControls(r.description) ||
          (BUTTON_COMMANDS.includes(r.name) ? BUTTON_LABEL : r.name),
        addon: addonLabel(r.addon, r.addonId),
        shortcut,
        takenBy: shortcut ? taken(shortcut) : null,
        active: false,
      });
    });
}

/** The row's right-hand cell: the shortcut, then `key taken by Vimma: <action>` when taken. */
export function commandRowText(item: CommandItem) {
  return [
    ...(item.shortcut ? [item.shortcut] : []),
    ...(item.takenBy ? [`key taken by Vimma: ${item.takenBy}`] : []),
  ].join(" · ");
}

/** A manifest's named keys that are a character (ShortcutUtils.validate's BASIC_KEYS). */
const SHORTCUT_CHARS: Readonly<Record<string, string>> = Object.freeze({ Comma: ",", Period: "." });

/**
 * ShortcutUtils.chromeModifierKeyMap (toolkit/modules/ShortcutUtils.sys.mjs): `Ctrl` and
 * `Command` are both accel, cmd on macOS and ctrl elsewhere; `MacCtrl` is ctrl.
 */
const SHORTCUT_MODIFIERS: Readonly<Record<string, string>> = Object.freeze({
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
 */
// Stryker disable next-line BooleanLiteral: the one caller always passes mac
function shortcutChord(shortcut: string, { mac = false }: { mac?: boolean } = {}): string | null {
  const parts = shortcut.split("+").map((p) => p.trim());
  const key = parts.pop()!;
  const modifiers: string[] = [];
  for (const p of parts) {
    if (!Object.hasOwn(SHORTCUT_MODIFIERS, p)) return null;
    modifiers.push(SHORTCUT_MODIFIERS[p]!);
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
 * @param shortcut as the add-on declares it ("Ctrl+Shift+Y")
 */
export function shortcutTakenBy(
  shortcut: string,
  keymap: { prefix: Chord; leader: Chord; keysOutsidePrefix: () => Map<string, string> },
  { mac = false }: { mac?: boolean } = {},
): string | null {
  const chord = shortcut ? shortcutChord(shortcut, { mac }) : null;
  if (!chord) return null;
  if (chord === formatKey(keymap.prefix)) return "prefix";
  const name = keymap.keysOutsidePrefix().get(chord) ?? null;
  return name && chord === formatKey(keymap.leader) ? "leader" : name;
}
