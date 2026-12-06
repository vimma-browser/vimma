/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The login key's work in one document (docs/specs/keyboard-logins.md behaviour 3, decisions 3
// and 4), for VimmaChild's `Vimma:LoginField` and `Vimma:LoginOpen`. Firefox's login manager
// says which inputs are login fields, so that the key and Firefox's fill agree on the login form;
// the list the key opens is Firefox's own, through the form fill controller's showPopup(). Nothing
// here reads a field's value or a saved login, and the reply carries no text of the page.
//
// `Vimma:LoginList` (behaviour 18, decision 24) gives the parent the rectangles it needs to tell
// whether a password manager's frame is the list drawn under the focused field: the field's, and
// those of the frames the parent names that this document embeds. Rectangles only, so that the
// reply says nothing of the page, the field or what the frames show.

import { LOGIN_LIST_MAX_FRAMES } from "../core/logins.mjs";
import { frameViewport } from "./hint-collect.mjs";

const lazy = /** @type {Lazy<"LoginManagerChild">} */ ({});
ChromeUtils.defineESModuleGetters(lazy, {
  LoginManagerChild: "resource://gre/modules/LoginManagerChild.sys.mjs",
});

const HTML_NS = "http://www.w3.org/1999/xhtml";

/** At most this many inputs of a document are looked at, so a huge page cannot stall the key. */
const MAX_INPUTS = 1000;

/** @typedef {{ el: HTMLInputElement, kind: "username" | "password" }} LoginField */

/**
 * The focused element, through open and closed shadow roots.
 * @param {Document} doc
 * @returns {Element | null}
 */
function deepActiveElement(doc) {
  let el = doc.activeElement;
  while (el?.openOrClosedShadowRoot?.activeElement) el = el.openOrClosedShadowRoot.activeElement;
  return el;
}

/**
 * Whether the user can type into `el`: Firefox opens no list in a read-only field
 * (LoginManagerChild.sys.mjs, #onUsernameFocus).
 * @param {HTMLInputElement} el
 */
function usable(el) {
  return (
    el.isConnected &&
    !el.disabled &&
    !el.readOnly &&
    el.checkVisibility({ visibilityProperty: true, opacityProperty: true })
  );
}

/** @param {HTMLInputElement} el @returns {LoginField} */
const fieldOf = (el) => ({ el, kind: el.hasBeenTypePassword ? "password" : "username" });

/**
 * The document's login field (behaviour 3): the focused field when Firefox's login manager
 * treats it as a login field; else the first visible username field of a login form, in
 * document order; else the first visible password field of a form without a visible username
 * field.
 * @param {Document} doc
 * @returns {LoginField | null}
 */
export function findLoginField(doc) {
  const win = doc.defaultView;
  // A sandboxed document has no saved logins (LoginFormState.getUserNameAndPasswordFields).
  if (!win || doc.nodePrincipal.isNullPrincipal) return null;
  let manager;
  try {
    manager = lazy.LoginManagerChild.forWindow(win);
  } catch {
    return null;
  }
  if (!manager) return null;
  if (doc.hasFocus()) {
    const el = deepActiveElement(doc);
    if (el?.localName === "input" && el.namespaceURI === HTML_NS) {
      const input = /** @type {HTMLInputElement} */ (el);
      if (usable(input) && manager.isLoginManagerField(input)) return fieldOf(input);
    }
  }
  const state = manager.stateForDocument(doc);
  /** @type {HTMLInputElement | null} */
  let password = null;
  let seen = 0;
  for (const el of doc.querySelectorAll("input")) {
    if (++seen > MAX_INPUTS) break;
    if (!usable(el)) continue;
    /** @type {(HTMLInputElement | null)[]} */
    let fields;
    try {
      // [username, new password, current password] of the field's form, as Firefox's fill finds
      // them, or nulls for a field that is no login field.
      fields = state.getUserNameAndPasswordFields(el);
    } catch {
      continue;
    }
    const username = fields[0];
    if (username === el) return { el, kind: "username" };
    if (!password && el.hasBeenTypePassword && !(username && usable(username))) password = el;
  }
  return password ? { el: password, kind: "password" } : null;
}

/**
 * `Vimma:LoginField`'s reply: which kind of login field the document has, and whether it is the
 * focused element of a focused document; null for none. No side effect.
 * @param {Document} doc
 * @returns {{ kind: "username" | "password", focused: boolean } | null}
 */
export function loginFieldReply(doc) {
  const found = findLoginField(doc);
  if (!found) return null;
  return { kind: found.kind, focused: doc.hasFocus() && deepActiveElement(doc) === found.el };
}

/**
 * `Vimma:LoginOpen`: finds the same field again, focuses it with `focus` (VimmaChild's, as `gi`
 * focuses a field) and opens Firefox's list for it.
 * @param {Document} doc
 * @param {(el: HTMLElement) => boolean} focus  whether the field took focus
 * @param {JSWindowActorChild["manager"]} frame  the frame's actors (its AutoComplete one)
 * @returns {boolean} whether the field has focus
 */
export function openLoginList(doc, focus, frame) {
  const found = findLoginField(doc);
  if (!found || !focus(found.el)) return false;
  // showPopup() closes a list that is open (nsFormFillController::ShowPopup), so one the field
  // already shows is left. Read after the focus: a list another field showed closed as that
  // field lost focus, and one the field's own focus asked for is not open yet (it opens when
  // the parent answers), so a second request only searches again.
  let listOpen = false;
  try {
    listOpen = frame.getActor("AutoComplete").popupOpen;
  } catch {
    // No AutoComplete actor in this frame: no list is open.
  }
  if (!listOpen) {
    try {
      Cc["@mozilla.org/satchel/form-fill-controller;1"]
        .getService(Ci.nsIFormFillController)
        .showPopup();
    } catch {
      // The field has focus all the same: the key's insert mode must follow it.
    }
  }
  return true;
}

/** @typedef {{ x: number, y: number, width: number, height: number }} PlainRect */

/**
 * A rectangle as four own numbers: a DOMRect's sides are on its prototype, so it would reach the
 * parent with none of them (core logins.mjs, parseLoginListReply).
 * @param {{ x: number, y: number, width: number, height: number }} r
 * @returns {PlainRect}
 */
const plain = (r) => ({ x: r.x, y: r.y, width: r.width, height: r.height });

/**
 * `Vimma:LoginList`'s reply (docs/specs/keyboard-logins.md, behaviour 18, decision 24): with
 * `field`, the rectangle of the focused text field of this focused document, or null; and the
 * viewport rectangle of each frame of `frames` (browsing context ids) whose element is in this
 * document and drawn, all in this document's CSS pixels. Only frames the parent asked for, and
 * only rectangles. No side effect.
 * @param {Document} doc
 * @param {unknown} data  `{ field?: boolean, frames?: number[] }`, from the parent
 * @returns {{ field: PlainRect | null, frames: { id: number, rect: PlainRect }[] }}
 */
export function loginListReply(doc, data) {
  const win = doc.defaultView;
  const want = /** @type {{ field?: unknown, frames?: unknown } | null | undefined} */ (data);
  /** @type {PlainRect | null} */
  let field = null;
  if (want?.field === true && win && doc.hasFocus()) {
    const el = deepActiveElement(doc);
    // A text field of any kind a manager fills (a password field too); not a text area.
    if (el?.localName === "input" && el.namespaceURI === HTML_NS) {
      const input = /** @type {HTMLInputElement} */ (el);
      if (input.mozIsTextField(false) && usable(input)) {
        field = plain(input.getBoundingClientRect());
      }
    }
  }
  /** @type {{ id: number, rect: PlainRect }[]} */
  const frames = [];
  const ids = Array.isArray(want?.frames) ? want.frames : [];
  for (const id of ids.slice(0, LOGIN_LIST_MAX_FRAMES)) {
    if (!win || !Number.isSafeInteger(id)) continue;
    const el = BrowsingContext.get(id)?.embedderElement;
    // Only a frame of this document, also one in a closed shadow root of it; drawn, since a
    // list the manager hid with opacity or visibility is not one to label.
    if (!el || el.ownerDocument !== doc || !el.isConnected) continue;
    if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    const rect = frameViewport(win, el);
    if (rect && frames.every((f) => f.id !== id)) frames.push({ id, rect: plain(rect) });
  }
  return { field, frames };
}
