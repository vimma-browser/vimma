/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Firefox's permission prompts (doorhangers) from the keyboard (docs/specs/toolbar-toggle.md
// decision 11a). The agent question line is the model (agent-prompt.mjs): `y` and `n`, counted
// only once the prompt is armed, and never from a field. Esc stays Firefox's: the prompt runs
// its own Esc action (PopupNotifications, `escAction`, the secondary one unless it says
// otherwise). The notice after an add-on install takes them too, with `p` for its checkbox
// ("Pin extension to toolbar", issue #868), and Esc presses its OK, since Firefox handles no Esc
// for it (issue #2106). In a passkey or security key prompt `n` is the button
// Esc runs and `y` the other one (docs/specs/webauthn-prompts.md, doorhangerButtons).

/**
 * @typedef {object} DoorhangerState
 * @property {boolean} open  a prompt is open in this window
 * @property {boolean} armed  it has shown for the arming delay with no key in between
 * @property {boolean} inField  focus is in an editable field (insert mode)
 * @property {boolean} inPrompt  focus is inside the prompt itself
 * @property {boolean} [promptField]  focus is in a text field of the prompt's own (the password
 * prompt's username and password)
 * @property {boolean} pending  a key sequence is under way (after ctrl+b)
 * @property {boolean} [repeat]  the key is held down
 * @property {boolean} [secondary]  false: the prompt has no secondary button, and `n` is not its
 * key (the post-install notice, which stays open until answered)
 * @property {boolean} [toggle]  the prompt shows a checkbox that `p` toggles (the post-install
 * notice's "Pin extension to toolbar")
 * @property {boolean} [listOpen]  the list on one of the prompt's buttons is open (the other
 * passkeys), and its own keys choose from it
 * @property {boolean} [composing]  an input method is composing text: its keys (Esc cancels the
 * composition) are the field's
 * @property {boolean} [escCloses]  Firefox runs no Esc of its own for the prompt, and Esc presses
 * its main button (the post-install notice, whose only answer is OK)
 * @property {boolean} [unreached]  focus is in a tab's page that Vimma does not reach (an
 * extension's own page): it stays in insert mode and takes every key, Vimma's Esc leaves no field
 * there, and so Esc is the one key that can reach an `escCloses` prompt
 */

/**
 * @typedef {{ kind: "pass" } | { kind: "wait" } | { kind: "allow" } | { kind: "block" }
 *   | { kind: "focus" } | { kind: "toggle" } | { kind: "close" }} DoorhangerKey
 * `pass`: not the prompt's key; `wait`: swallowed, and the arming delay starts again (a key
 * typed on through the prompt never answers it); `allow` / `block`: the prompt's main or
 * secondary button; `focus`: focus moves into the prompt, onto its first button (or its
 * checkbox); `toggle`: the prompt's checkbox; `close`: Esc on an `escCloses` prompt, its main
 * button.
 */

/**
 * What `key` (formatKey's notation) does while a prompt may be open.
 * @param {string} key
 * @param {DoorhangerState} s
 * @returns {DoorhangerKey}
 */
export function doorhangerKey(key, s) {
  if (!s.open || s.pending || s.composing) return { kind: "pass" };
  // An open list has a highlighted row, which Enter chooses: `y` pressing the button's answer
  // instead would choose another one than the user is looking at. The keys stay the list's
  // (Firefox's menu: arrow keys, Enter, Esc, type-ahead), not swallowed (webauthn-prompts.md).
  if (s.listOpen) return { kind: "pass" };
  // Esc on the notice: in a field Vimma reaches, Vimma's Esc leaves the field first. Before the
  // notice is armed it passes, as the pop-up bar's Esc does, so that an Esc meant for something
  // else is not lost.
  if (key === "esc" && s.escCloses) {
    if (s.promptField || (s.inField && !s.inPrompt && !s.unreached)) return { kind: "pass" };
    return s.armed && !s.repeat ? { kind: "close" } : { kind: "pass" };
  }
  // Typing in a field is never an answer, in the page, in the chrome or in the prompt's own
  // fields. Elsewhere in the prompt, focus is on its buttons or its checkbox, where a letter
  // types nothing.
  if ((s.inField && !s.inPrompt) || s.promptField) return { kind: "pass" };
  if (key === "tab") return s.inPrompt ? { kind: "pass" } : { kind: "focus" };
  if (key === "n" && s.secondary === false) return { kind: "pass" };
  if (key !== "y" && key !== "n" && !(key === "p" && s.toggle)) return { kind: "pass" };
  if (!s.armed || s.repeat) return { kind: "wait" };
  if (key === "p") return { kind: "toggle" };
  return { kind: key === "y" ? "allow" : "block" };
}

/** The popupid of every prompt Firefox's WebAuthn code shows (WebAuthnPromptHelper.sys.mjs,
 * WebAuthnRelatedOriginFetcher.sys.mjs). */
const WEBAUTHN_PREFIX = "webauthn-prompt-";

/**
 * @typedef {"main" | "secondary" | null} DoorhangerButton  a prompt's button, or none
 */

/**
 * Which of a prompt's buttons `y` (`allow`) and `n` (`block`) press. `n` is the button Esc runs,
 * the safe answer, and `y` the other one. A permission prompt's Esc runs its secondary button, so
 * `y` is its main button. Firefox's WebAuthn prompts make Cancel their main button: choosing a
 * passkey and "touch your security key" have Esc run it (`escAction: "buttoncommand"`), and the
 * passkey notices (no device, PIN not set, too many tries) show Cancel alone, whose Esc only
 * hides the prompt; in both `n` presses Cancel, so that `y` never cancels.
 * @param {{ popupid: string, escAction?: string, secondary: boolean }} p  the prompt's id, its
 *   `escAction` (PopupNotifications.show's option) and whether it shows its secondary button
 * @returns {{ yes: DoorhangerButton, no: DoorhangerButton }}
 */
export function doorhangerButtons({ popupid, escAction, secondary }) {
  const other = secondary ? "secondary" : null;
  if (escAction === "buttoncommand") return { yes: other, no: "main" };
  if (popupid.startsWith(WEBAUTHN_PREFIX) && !secondary) return { yes: null, no: "main" };
  return { yes: "main", no: other };
}

/** A button's label in the hint: one line, short. */
const HINT_LABEL_MAX = 24;

/** @param {string} label */
function hintLabel(label) {
  const text = label.trim().replace(/\s+/g, " ").toLowerCase();
  return text.length > HINT_LABEL_MAX ? `${text.slice(0, HINT_LABEL_MAX - 1)}…` : text;
}

/**
 * The keys line shown inside an armed prompt, named after the buttons `y` and `n` press (an empty
 * label leaves the key out). With focus in a field
 * outside the prompt (a login form that keeps the page leaves it in the password field), the keys
 * are the field's text, so the line starts with the way out: Esc leaves the field and keeps the
 * prompt open. The same holds in hint, copy and element mode, which keep the keys too. A prompt
 * with a checkbox `p` toggles names it after the checkbox's label. A prompt with more answers in
 * its button's list (`more`: the other passkeys) says that `Tab`, then `↓` on that button, opens
 * the list, where Firefox's own arrow keys and `Enter` choose.
 * A notice that Esc closes (`escCloses`), with focus in a page Vimma does not reach
 * (`unreached`), offers `Esc` alone, named after its main button.
 * @param {{ main: string, secondary: string, toggle?: string, inField?: boolean,
 *   more?: boolean, escCloses?: boolean, unreached?: boolean }} labels  `main` is the label of
 *   `y`'s button, `secondary` of `n`'s
 */
export function doorhangerHint({
  main,
  secondary,
  toggle = "",
  inField = false,
  more = false,
  escCloses = false,
  unreached = false,
}) {
  // In a page Vimma does not reach, Esc is the notice's only key: y and p are the page's.
  if (escCloses && unreached && main.trim()) return `Esc ${hintLabel(main)}`;
  /** @type {string[]} */
  const parts = [];
  if (main.trim()) parts.push(`y ${hintLabel(main)}`);
  if (secondary.trim()) parts.push(`n ${hintLabel(secondary)}`);
  if (toggle.trim()) parts.push(`p ${hintLabel(toggle)}`);
  // From a field, Tab is the field's; leaving `Tab buttons` out keeps the line on one row.
  if (inField) return `Esc, then ${parts.join(" · ")}`;
  parts.push(more ? "Tab, ↓ more" : "Tab buttons");
  return parts.join(" · ");
}

/**
 * @typedef {object} PopupBarState
 * @property {boolean} open  the selected page shows Firefox's pop-up blocked bar
 * @property {boolean} armed  it has shown for the arming delay with no key in between
 * @property {boolean} inField  focus is in an editable field (insert mode)
 * @property {boolean} pending  a key sequence is under way (after ctrl+b)
 * @property {boolean} [repeat]  the key is held down
 * @property {boolean} [agent]  the page is in the agent workspace, whose pages get no permissions
 * @property {boolean} [locked]  `dom.disable_open_during_load` is locked: the site's permission
 *   is not the user's to change, as Firefox's options menu has it, so only Esc answers
 */

/**
 * What `key` does while the pop-up blocked bar may show (docs/specs/popup-blocked.md): the
 * permission prompt's keys and guards, with Esc to close the bar, since the bar has no Esc of its
 * own. Tab never moves focus onto the bar, whose own controls stay the mouse's. An Esc before the
 * bar is armed stays the page's: a page can raise the bar just as Esc is pressed.
 * @param {string} key
 * @param {PopupBarState} s
 * @returns {{ kind: "pass" | "wait" | "allow" | "block" | "close" }}
 */
export function popupBarKey(key, s) {
  if (!s.open || s.pending || s.inField || s.agent) return { kind: "pass" };
  if (key === "esc") return s.armed && !s.repeat ? { kind: "close" } : { kind: "pass" };
  if ((key !== "y" && key !== "n") || s.locked) return { kind: "pass" };
  if (!s.armed || s.repeat) return { kind: "wait" };
  return { kind: key === "y" ? "allow" : "block" };
}

/**
 * The pop-up blocked bar's keys line, the permission prompt's (doorhangerHint) with Esc to close.
 * From a field, or in hint, copy and element mode, it starts with the way out. With the pop-up
 * pref locked only Esc answers (popupBarKey).
 * @param {{ inField?: boolean, locked?: boolean }} s
 */
export function popupBarHint({ inField = false, locked = false }) {
  if (locked) return inField ? "Esc, then Esc close" : "Esc close";
  return inField ? "Esc, then y allow · n block" : "y allow · n block · Esc close";
}

/**
 * @typedef {object} BarState
 * @property {boolean} open  the selected page shows a notification bar other than the pop-up
 *   blocked bar
 * @property {boolean} armed  it has shown for the arming delay with no key in between
 * @property {boolean} inField  focus is in an editable field (insert mode), or on the bar itself
 * @property {boolean} pending  a key sequence is under way (after ctrl+b)
 * @property {boolean} [repeat]  the key is held down
 * @property {boolean} [agent]  the page is in the agent workspace
 * @property {boolean} [buttons]  the bar has buttons of its own
 * @property {boolean} [dismissable]  the bar has a close button
 * @property {boolean} [inBar]  focus is on the bar itself, its buttons or its close button
 * @property {boolean} [onButton]  focus is on one of the bar's own buttons (not its close
 *   button), and the button is enabled
 */

/**
 * What `key` does while another of Firefox's notification bars shows over the page
 * (docs/specs/notification-bars.md). Such a bar has no answer Vimma could name for `y` and `n`
 * (its buttons are whatever the feature behind it chose), so `Tab` moves focus onto its buttons,
 * where Firefox's own Tab, Enter and Space work, and `Esc` closes it as its close button does.
 * Both have the pop-up bar's guards: only once armed, never held, from a field or during a key
 * sequence, and an early key stays the page's: a page can raise a bar just as it is pressed.
 * With focus on the bar, Esc closes the bar at once, since the user moved focus there, and Enter
 * on one of its buttons presses it: Firefox does that on Linux, but on macOS it leaves Enter on a
 * focused XUL button to the window's default button (XULButtonElement::PostHandleEvent), and a
 * bar has none. Every other key stays Firefox's.
 * @param {string} key
 * @param {BarState} s
 * @returns {{ kind: "pass" | "focus" | "close" | "press" }}
 */
export function barKey(key, s) {
  if (s.inBar) {
    if (!s.open || s.pending || s.repeat || s.agent) return { kind: "pass" };
    if (key === "esc" && s.dismissable) return { kind: "close" };
    if (key === "enter" && s.onButton) return { kind: "press" };
    return { kind: "pass" };
  }
  if (!s.open || s.pending || s.inField || s.agent || !s.armed || s.repeat) {
    return { kind: "pass" };
  }
  if (key === "esc" && s.dismissable) return { kind: "close" };
  if (key === "tab" && (s.buttons || s.dismissable)) return { kind: "focus" };
  return { kind: "pass" };
}

/**
 * The keys line of a bar barKey answers. From a field, or in hint, copy and element mode, it
 * starts with the way out, as the pop-up bar's does; on the bar itself it names Firefox's Enter.
 * @param {{ inField?: boolean, dismissable?: boolean, inBar?: boolean }} s
 */
export function barHint({ inField = false, dismissable = false, inBar = false }) {
  if (inBar) return dismissable ? "Enter press · Esc close" : "Enter press";
  if (inField) return "Esc, then Tab buttons";
  return dismissable ? "Tab buttons · Esc close" : "Tab buttons";
}

/**
 * @typedef {object} DialogState
 * @property {boolean} armed  it has shown for the arming delay with no key in between
 * @property {boolean} inField  focus is in one of the dialog's text fields
 * @property {boolean} pending  a key sequence is under way (after ctrl+b)
 * @property {boolean} accept  the dialog shows its main button
 * @property {boolean} cancel  the dialog shows its cancel button, the one Esc runs
 * @property {boolean} [repeat]  the key is held down
 */

/**
 * What `key` does in one of Firefox's dialogs over a tab or the window (docs/specs/
 * firefox-dialogs.md): the permission prompt's keys and guards. `y` runs the main button and `n`
 * the cancel button, the one Esc already runs and the safe choice ("Stay on page", "Cancel").
 * Esc, Enter and Tab stay Firefox's. A dialog's text field types the letters.
 * @param {string} key
 * @param {DialogState} s
 * @returns {{ kind: "pass" | "wait" | "accept" | "cancel" }}
 */
export function dialogKey(key, s) {
  if (s.pending || s.inField) return { kind: "pass" };
  if (!(key === "y" && s.accept) && !(key === "n" && s.cancel)) return { kind: "pass" };
  if (!s.armed || s.repeat) return { kind: "wait" };
  return { kind: key === "y" ? "accept" : "cancel" };
}

/**
 * The keys line inside a dialog, named after its own buttons. With a text field (a page's
 * prompt(), a sign-in) the letters type, and the line names Enter and Esc, which Firefox gives
 * the dialog.
 * @param {{ accept: string, cancel: string, field?: boolean }} labels
 */
export function dialogHint({ accept, cancel, field = false }) {
  const [yes, no] = field ? ["Enter", "Esc"] : ["y", "n"];
  const parts = [`${yes} ${hintLabel(accept)}`];
  if (cancel.trim()) parts.push(`${no} ${hintLabel(cancel)}`);
  return parts.join(" · ");
}
