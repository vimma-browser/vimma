/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// While a menu is open, every key is the menu's, as in Firefox (#1862). The popup manager takes
// the keys of the topmost open <menupopup> (an access key, the arrows, Esc) in a capture
// listener on its document (nsXULPopupManager::UpdateKeyboardListeners, KeyDown and KeyPress,
// Firefox 161), which runs after Vimma's on the window. A context menu leaves focus on the page,
// so normal mode's bindings took its access keys first: p opened the clipboard's URL instead of
// the link in a private window. A <panel> (the main menu, the downloads panel) is not a menu
// there and takes only Esc, so Vimma's keys stay on under one.

/**
 * The window's menupopups that have started showing and were not yet seen closed: a menu, a
 * submenu, a context menu, a toolbar button's menu or a page's <select> list, including those
 * in a shadow tree.
 */
export class OpenMenus {
  /** @param {Window} win */
  constructor(win) {
    this.win = win;
    /** @type {Set<XULPopupElement>} */
    this.popups = new Set();
    win.addEventListener("popupshowing", this, true);
  }

  /** @param {Event} e */
  handleEvent(e) {
    // A popup in a shadow tree reaches the window retargeted to its host.
    const popup = /** @type {XULPopupElement} */ (e.originalTarget);
    if (popup.localName === "menupopup") this.popups.add(popup);
  }

  /**
   * Whether an open menu takes the keys. One with `ignorekeys="true"` leaves them to the focused
   * element (the URL bar's suggestions, a <select> list's search field), as the popup manager
   * does. One with "shortcuts" still counts: the popup manager lets accel chords through it, but
   * the prefix waits for the menu all the same.
   */
  takesKeys() {
    let takes = false;
    for (const popup of this.popups) {
      // A popup cancelled in popupshowing, or hidden since, fires nothing more to listen for.
      if (popup.state !== "open" && popup.state !== "showing") this.popups.delete(popup);
      else if (popup.getAttribute("ignorekeys") !== "true") takes = true;
    }
    return takes;
  }

  destroy() {
    this.win.removeEventListener("popupshowing", this, true);
    this.popups.clear();
  }
}
