/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// ctrl+j and ctrl+m as Enter (docs/specs/key-handling-batch.md § 2), and ctrl+n and ctrl+p as
// ArrowDown and ArrowUp in a page's suggestion list (docs/specs/page-suggestions.md), in the
// parent process: a real key press in a browser window, at its focused element, a chrome field
// (edit-keys) or a page's field through its <browser> (VimmaActors), as a keyboard's key goes. A
// KeyboardEvent made by script is untrusted, so a form would not submit, the editor would add no
// line and Firefox's form autocomplete would not move; a TextInputProcessor's keys are trusted,
// as Vimma's control socket uses for its send-keys. Not in the content process: a keypress there
// needs its edit commands from the parent, which BrowserParent::RecvRequestNativeKeyBindings
// gives only under automation.

/** The keys pressed this way, with their DOM key codes. */
let pressing = false;

/**
 * Whether a key pressed here is being dispatched now: the window's own key listeners see it
 * first, synchronously inside the processor's keydown and keyup, and must leave it to the page.
 * Otherwise a press that comes late could complete a Vimma sequence the user began meanwhile
 * (`ctrl+b`, resize mode's arrows), and a suggestion action bound to an arrow key would press
 * itself again (docs/security/13-page-modes.md K6).
 */
export const pressingKey = (): boolean => pressing;

// Escape: the second Esc of the login wait, once Firefox's own list of the field took the first
// (host/VimmaHost.sys.mjs, `_escapeReplied`; docs/security/13-page-modes.md K19).
const KEY_CODES = Object.freeze({ Enter: 13, ArrowUp: 38, ArrowDown: 40, Escape: 27 });

/**
 * Presses and releases `key` in `win`, once the key being dispatched now is done: a
 * TextInputProcessor cannot begin a transaction on a widget mid-dispatch
 * (TextEventDispatcher::BeginInputTransactionInternal). The processor keeps its own modifier
 * state, so the key goes without the ctrl still held on the keyboard: ctrl+Enter is another
 * key (the address bar adds www. and .com), and ctrl+ArrowDown moves a field's caret instead of
 * a page's suggestion list (docs/specs/page-suggestions.md decision 2).
 * @param win  a browser window
 * @param stillFocused  checked then: the field may have lost focus meanwhile
 */
export function pressKeyLater(
  win: Window,
  key: keyof typeof KEY_CODES,
  stillFocused: () => boolean,
): void {
  Services.tm.dispatchToMainThread(() => {
    if (win.closed || !stillFocused()) return;
    const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
    // False while an IME composes: the key is the IME's then, so none is sent.
    if (!tip.beginInputTransaction(win, () => true)) return;
    const event = new win.KeyboardEvent("", {
      key,
      code: key,
      keyCode: KEY_CODES[key],
    });
    pressing = true;
    try {
      tip.keydown(event);
      tip.keyup(event);
    } finally {
      pressing = false;
    }
  });
}
