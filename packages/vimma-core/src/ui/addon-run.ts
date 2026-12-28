/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The pure half of the extension layer (docs/specs/keyboard-logins.md, decision 13): what a
 * target is, how `config.toml` and a command row write one, and the one choice of whether and how
 * it runs. Every path that runs something of an extension (`Enter` in the add-on picker, `:addon`,
 * the command picker, `[addons.keys]` and the login key) goes through planAddonRun, so the checks
 * Firefox's own key set would have made (decision 6) live here once. Nothing here knows logins,
 * password managers or Firefox; the host reads the add-on and makes the call.
 */
import { truncate } from "./statusbar.ts";
import { UNSAFE_TO_SHOW } from "../text/unsafe-chars.ts";

/**
 * What the layer runs: one of the add-on's commands, or (`command: null`) its toolbar button,
 * which opens its popup or fires its click.
 */
export type AddonTarget = { id: string; command: string | null };
/**
 * What the host read for the target's add-on, through the add-on picker's filter; null when no
 * listed add-on has the id.
 */
export type AddonRunState = {
  name: string;
  enabled: boolean;
  privateAllowed: boolean;
  commands: readonly string[];
};

export const ADDON_ID_MAX = 128;
export const ADDON_COMMAND_MAX = 128;
/**
 * Firefox's command names that mean the button (ExtensionShortcuts.sys.mjs, buildKey). Firefox
 * itself sends the one that does not match the manifest's version (an MV2 add-on's
 * `_execute_action`) to onCommand instead; both are the button here by gap G1's default, because
 * either name in `config.toml` can only mean the button.
 */
export const BUTTON_COMMANDS = Object.freeze(["_execute_action", "_execute_browser_action"]);
/** Page actions and sidebars: not run from Vimma (addon-manager, Out of scope; gap G1). */
export const UNSUPPORTED_COMMANDS = Object.freeze([
  "_execute_page_action",
  "_execute_sidebar_action",
]);

/** How wide a name, label, id or command in a notice may be, in the status bar's columns. */
const SHOWN_MAX = 64;

// C0, DEL, C1, the line and paragraph separators, Unicode's format characters (the bidi controls
// and the zero-width ones) and lone surrogates: none is in an add-on id or a command name a
// manifest declares, and each could make a key or a help row read as something else.
// eslint-disable-next-line no-control-regex -- the control characters are what it matches
const UNSAFE_TARGET = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Cf}\p{Cs}]/u;

/**
 * Whether `text` holds a character no add-on id or command name may: also the rule for
 * `[passwords] manager` and `fill_command` (docs/security/08-config-toml.md F13).
 */
export const hasUnsafeTargetChar = (text: string) => UNSAFE_TARGET.test(text);
// What an add-on's own name may not carry into a notice: the controls, and the bidi controls that
// could reorder the rest of the line. Other zero-width characters stay: they reorder nothing, and
// emoji names need the joiner.
const UNSAFE_SHOWN = new RegExp(UNSAFE_TO_SHOW, "g");

/** Characters, not UTF-16 units: a limit counts what the user wrote. */
const length = (text: string) => [...text].length;

/**
 * An add-on's own text (its name, a command's description or shortcut) without the controls and
 * bidi controls that could make a row or a notice read as something else.
 */
export const withoutControls = (text: string) => text.replace(UNSAFE_SHOWN, "");

/** A name, label, id or command as a notice shows it: without controls, at most 64 columns. */
export const shown = (text: string) => truncate(withoutControls(text), SHOWN_MAX, "end");

/**
 * An add-on's name as a picker row shows it: without controls, and by its id when the name shows
 * as nothing, as planAddonRun and noCommandsText name it in a notice. Not cut to a width: the
 * picker lays out its own rows.
 */
export const addonLabel = (name: string, id: string) =>
  withoutControls(name) || withoutControls(id) || "Unnamed add-on";

const unsupportedText = (command: string): string =>
  `${shown(command)}: page actions and sidebars are not run from Vimma`;

const EMPTY_COMMAND = `the command after "/" is empty (write the id alone for the add-on's button)`;

/**
 * `"<id>"` or `"<id>/<command>"`, as an `[addons.keys]` key and a command row's id write it. Split
 * at the first "/": an add-on id has none. Refuses, with a one-line reason: an empty id or
 * command, either over its limit, a control character, an UNSUPPORTED_COMMANDS name. A
 * BUTTON_COMMANDS name gives `command: null`.
 */
export function parseAddonTarget(text: string): { target: AddonTarget } | { error: string } {
  const slash = text.indexOf("/");
  const id = slash < 0 ? text : text.slice(0, slash);
  const command = slash < 0 ? null : text.slice(slash + 1);
  if (UNSAFE_TARGET.test(text)) {
    return { error: "an add-on target must not hold a control or invisible character" };
  }
  if (!id) return { error: "the add-on id is empty" };
  // Firefox's ids (a GUID or an email-like name) never hold whitespace, so a space is a typo, and
  // an entry kept with it could only ever say that the add-on is not installed.
  if (/\s/u.test(id)) return { error: "the add-on id must not hold a space" };
  if (length(id) > ADDON_ID_MAX) {
    return { error: `the add-on id is longer than ${ADDON_ID_MAX} characters` };
  }
  if (command === null) return { target: Object.freeze({ id, command: null }) };
  if (!command) return { error: EMPTY_COMMAND };
  if (length(command) > ADDON_COMMAND_MAX) {
    return { error: `the command is longer than ${ADDON_COMMAND_MAX} characters` };
  }
  if (UNSUPPORTED_COMMANDS.includes(command)) return { error: unsupportedText(command) };
  return {
    target: Object.freeze({ id, command: BUTTON_COMMANDS.includes(command) ? null : command }),
  };
}

/**
 * parseAddonTarget's inverse: the id alone for the button, `<id>/<command>` for a command. */
export function addonTargetText(target: AddonTarget): string {
  return target.command === null ? target.id : `${target.id}/${target.command}`;
}

/**
 * Why an add-on does not run, and the add-on picker's key that changes it: `x` turns it on,
 * `P` allows it in private windows. `picker` is how the user opens the picker, its key or
 * `:addons` (docs/specs/unbind-all.md behaviour 11).
 */
export function addonRefusal(why: "disabled" | "private", name: string, picker: string): string {
  return why === "disabled"
    ? `${name} is disabled (x in ${picker} enables it)`
    : `${name} is not allowed in private windows (P in ${picker})`;
}

/**
 * Decision 6 and behaviours 7, 8 and 13, as one pure choice. The checks run in this order: not
 * installed, disabled, a private window the add-on is not allowed in, then the command. The
 * private window comes before the popup fallback, so `missing: "popup"` never opens a popup there.
 * A target built by hand with one of Firefox's button names is the button, and one with an empty
 * command, a page action or a sidebar is refused as parseAddonTarget refuses it. An add-on whose
 * name is empty is named by its id.
 * @param options missing: what a command the add-on does not declare does; label: the name to
 *   say when the add-on is not installed (else its id)
 */
export function planAddonRun(
  target: AddonTarget,
  addon: AddonRunState | null,
  {
    privateWindow,
    // Stryker disable next-line StringLiteral: only "popup" is compared with
    missing = "refuse",
    label,
    picker,
  }: {
    privateWindow: boolean;
    missing?: "refuse" | "popup";
    label?: string;
    /** how the user opens the add-on picker, key-hints' addonsHow */
    picker: string;
  },
): Readonly<
  { run: "button"; notice?: string } | { run: "command"; command: string } | { refuse: string }
> {
  if (!addon) return Object.freeze({ refuse: `${shown(label ?? target.id)} is not installed` });
  const name = shown(addon.name) || shown(target.id);
  if (!addon.enabled) return Object.freeze({ refuse: addonRefusal("disabled", name, picker) });
  if (privateWindow && !addon.privateAllowed) {
    return Object.freeze({ refuse: addonRefusal("private", name, picker) });
  }
  const { command } = target;
  if (command === null || BUTTON_COMMANDS.includes(command)) {
    return Object.freeze({ run: "button" });
  }
  if (!command) return Object.freeze({ refuse: EMPTY_COMMAND });
  if (UNSUPPORTED_COMMANDS.includes(command)) {
    return Object.freeze({ refuse: unsupportedText(command) });
  }
  if (addon.commands.includes(command)) {
    return Object.freeze({ run: "command", command });
  }
  const none = `${name} has no command ${shown(command)}`;
  if (missing === "popup") {
    return Object.freeze({
      run: "button",
      notice: `${none}: opened its popup`,
    });
  }
  return Object.freeze({ refuse: none });
}
