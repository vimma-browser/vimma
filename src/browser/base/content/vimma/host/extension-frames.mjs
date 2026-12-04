/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Whose frame it is (docs/specs/keyboard-logins.md, behaviour 9 and decision 8;
// docs/security/13-page-modes.md, K17). A frame of an extension embedded in a web page, such as
// a password manager's menu, takes the user's keys while it has focus: `j` and `x` reach the
// menu instead of scrolling the page under it or closing the tab. The parent reads this from
// the browsing context itself, the focus manager's focused frame and its document's principal,
// never from a report of a page's, so a page cannot claim it; and nothing is stored, so there is
// no state for a page to move. The extension's frame has no actor of Vimma's.

import { actorFor } from "../actors/actor-for.mjs";

/** @param {CanonicalBrowsingContext | null | undefined} bc */
const isExtensions = (bc) => !!bc?.currentWindowGlobal?.documentPrincipal?.addonPolicy;

/**
 * Whether `bc` is a frame of an extension embedded in a web page: it has a parent context, its
 * document's principal is an extension's (`currentWindowGlobal.documentPrincipal.addonPolicy`),
 * and its top document's is not. Read in the parent from the browsing context; nothing a page or
 * a frame reports.
 * @param {CanonicalBrowsingContext | null | undefined} bc
 * @returns {boolean}
 */
export function isEmbeddedExtensionFrame(bc) {
  if (!bc?.parent || !isExtensions(bc)) return false;
  return !isExtensions(/** @type {CanonicalBrowsingContext} */ (bc.top));
}

/**
 * The focused frame of `browser`'s tab when it is one
 * (Services.focus.focusedContentBrowsingContext), else null.
 * @param {MozBrowser} browser
 * @returns {CanonicalBrowsingContext | null}
 */
export function focusedExtensionFrame(browser) {
  const top = browser.browsingContext;
  const frame = Services.focus.focusedContentBrowsingContext;
  return top && frame?.top === top && isEmbeddedExtensionFrame(frame) ? frame : null;
}

/**
 * Esc with focus in `frame`: the nearest frame above it with Vimma's actor blurs the element
 * the frame is in, which gives focus to that frame's document (nsFocusManager::ClearFocus on an
 * ancestor of the focused frame). A plain Vimma:Blur, with no generation: the keys typed in the
 * frame were never that document's.
 * @param {CanonicalBrowsingContext} frame
 */
export function leaveExtensionFrame(frame) {
  /** @param {BrowsingContext | null} c */
  const up = (c) => /** @type {CanonicalBrowsingContext | null} */ (c?.parent ?? null);
  let bc = up(frame);
  while (bc && !actorFor(bc)) bc = up(bc);
  actorFor(bc)?.sendAsyncMessage("Vimma:Blur", {});
}

/** How many refreshes of the window the parent looks again for the new frame. */
const SETTLE_FRAMES = 30;

/**
 * A page's window lost focus (VimmaParent's Vimma:FrameFocus), perhaps to an extension's frame:
 * calls `show` once `browser`'s focused frame is one, so the status bar's mode follows focus
 * into it. The parent's focus manager hears of the new frame through messages of its own, which
 * under load can come after the page's, so it is looked at again on the window's next
 * refreshes, for about half a second at most; a focus that went anywhere else calls nothing.
 * @param {MozBrowser} browser
 * @param {() => void} show
 */
export function afterFrameFocus(browser, show) {
  const win = browser.ownerDocument?.defaultView;
  /** @param {number} left */
  const look = (left) => {
    if (focusedExtensionFrame(browser)) show();
    else if (left > 0 && win && !win.closed) win.requestAnimationFrame(() => look(left - 1));
  };
  look(SETTLE_FRAMES);
}
