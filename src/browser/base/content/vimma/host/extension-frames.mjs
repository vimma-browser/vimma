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
 * Whether `bc`'s document is an extension's or sits in a frame of one: its principal, or a
 * sandboxed document's precursor principal, has an add-on policy, or its address is
 * `moz-extension:`, for it or any frame above it. Read in the parent from the browsing contexts,
 * as isEmbeddedExtensionFrame; an agent's console read leaves such frames out (security.md M30).
 * @param {BrowsingContext | null | undefined} bc
 * @returns {boolean}
 */
export function inExtensionFrame(bc) {
  for (let c = bc; c; c = c.parent) {
    const global = /** @type {CanonicalBrowsingContext} */ (c).currentWindowGlobal;
    const principal = global?.documentPrincipal;
    if (principal?.addonPolicy || principal?.precursorPrincipal?.addonPolicy) return true;
    if (global?.documentURI?.schemeIs("moz-extension")) return true;
  }
  return false;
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
 * Tabs still looking for focus in an extension's frame (afterFrameFocus): the refreshes left.
 * One look per tab at a time, so a page that blurs its window over and over starts no more.
 * @type {WeakMap<MozBrowser, number>}
 */
const looking = new WeakMap();

/**
 * Tabs whose status bar was last drawn for focus in an extension's frame: a focus report from a
 * frame with Vimma's actor draws it again (leftExtensionFrame), and no other report does.
 * @type {WeakSet<MozBrowser>}
 */
const shown = new WeakSet();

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
  const running = looking.has(browser);
  looking.set(browser, SETTLE_FRAMES);
  if (running) return;
  const win = browser.ownerDocument?.defaultView;
  const look = () => {
    if (focusedExtensionFrame(browser)) {
      looking.delete(browser);
      shown.add(browser);
      show();
      return;
    }
    const left = (looking.get(browser) ?? 0) - 1;
    if (left < 0 || !win || win.closed) {
      looking.delete(browser);
      return;
    }
    looking.set(browser, left);
    win.requestAnimationFrame(look);
  };
  look();
}

/**
 * Focus is reported in a frame of `browser`'s tab with Vimma's actor: whether the status bar was
 * last drawn for an extension's frame, and so must read the mode again.
 * @param {MozBrowser} browser
 */
export function leftExtensionFrame(browser) {
  return shown.delete(browser);
}

/**
 * The document (inner window ID) of the extension frame each tab's user made theirs with a key
 * or a press: while focus is in it, it stays theirs for an agent (mcp-drive D13), also while the
 * user only reads it, as a page field the user typed in does (VimmaHost's userInsertDoc).
 * @type {WeakMap<MozBrowser, number>}
 */
const userFrames = new WeakMap();

/**
 * The user's input went to `browser`'s tab: the extension frame focus is in, if any, is theirs.
 * @param {MozBrowser} browser
 */
export function markUserFrame(browser) {
  const id = focusedExtensionFrame(browser)?.currentWindowGlobal?.innerWindowId;
  if (id) userFrames.set(browser, id);
}

/**
 * Whether focus is in an extension frame of `browser`'s tab that the user made theirs.
 * @param {MozBrowser} browser
 */
export function isUserFrame(browser) {
  const id = focusedExtensionFrame(browser)?.currentWindowGlobal?.innerWindowId;
  return !!id && userFrames.get(browser) === id;
}
