/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Whose frame it is (docs/specs/keyboard-logins.md, behaviour 9 and decision 8;
// docs/security/13-page-modes.md, K17). A frame of an extension embedded in a web page, such as
// a password manager's menu, takes the user's keys while it has focus: `j` and `x` reach the
// menu instead of scrolling the page under it or closing the tab. The parent reads this from
// the browsing context itself, the focus manager's focused frame and its document's principal,
// never from a report of a page's, so a page cannot claim it; and nothing is stored, so there is
// no state for a page to move. The extension's frame has no main actor of Vimma's, only the
// hints actor of K18 (actors/VimmaFrameHintsChild.sys.mts).

import { actorFor } from "../actors/actor-for.mjs";
import { isEmbeddedExtensionFrame } from "../actors/extension-frame.mjs";

// The check itself is in actors/, where the hint collection asks it too.
export { isEmbeddedExtensionFrame };

/**
 * Whether `bc`'s document is an extension's or sits in a frame of one: its principal, or a
 * sandboxed document's precursor principal, has an add-on policy, or its address is
 * `moz-extension:`, for it or any frame above it. Read in the parent from the browsing contexts,
 * as isEmbeddedExtensionFrame; an agent's console read leaves such frames out (security.md M30).
 */
export function inExtensionFrame(bc: BrowsingContext | null | undefined): boolean {
  for (let c = bc; c; c = c.parent) {
    const global = (c as CanonicalBrowsingContext).currentWindowGlobal;
    const principal = global?.documentPrincipal;
    if (principal?.addonPolicy || principal?.precursorPrincipal?.addonPolicy) return true;
    if (global?.documentURI?.schemeIs("moz-extension")) return true;
  }
  return false;
}

/**
 * The frame above `bc`: its parent, or for a top context held in a <browser> of a page's own
 * (about:addons' inline options page, inline-options-browser.mjs), that page's context. A tab's
 * own top context is held in the chrome window, whose context is no content one: null. Read in
 * the parent from the browsing contexts; a web page cannot make a <browser> element (XUL).
 */
function frameAbove(bc: CanonicalBrowsingContext): CanonicalBrowsingContext | null {
  if (bc.parent) return bc.parent;
  const outer = bc.embedderWindowGlobal?.browsingContext ?? null;
  return outer?.isContent ? outer : null;
}

/**
 * The focused frame of `browser`'s tab when it is one
 * (Services.focus.focusedContentBrowsingContext), else null. An extension's page that
 * about:addons shows in a <browser> of its own is a context tree apart from the tab's, and counts
 * as an extension's frame in about:addons (#2567). about:addons runs in the parent process, whose
 * own focus moves never reach focusedContentBrowsingContext (only a content process sets it,
 * nsFocusManager::SetFocusedBrowsingContextInChrome): focus is in that page only while the
 * parent's focused element is the <browser> holding it.
 */
export function focusedExtensionFrame(browser: MozBrowser): CanonicalBrowsingContext | null {
  const top = browser.browsingContext;
  const frame = Services.focus.focusedContentBrowsingContext;
  if (!top || !frame) return null;
  if (frame.top === top) return isEmbeddedExtensionFrame(frame) ? frame : null;
  if (!frame.currentWindowGlobal?.documentPrincipal?.addonPolicy) return null;
  const holder = frame.top.embedderElement;
  if (!holder || Services.focus.focusedElement !== holder) return null;
  let outer: CanonicalBrowsingContext | null = frame.top;
  while (outer && outer !== top) outer = frameAbove(outer)?.top ?? null;
  return outer && !top.currentWindowGlobal?.documentPrincipal?.addonPolicy ? frame : null;
}

/**
 * Esc with focus in `frame`: the nearest frame above it with Vimma's actor blurs the element
 * the frame is in, which gives focus to that frame's document (nsFocusManager::ClearFocus on an
 * ancestor of the focused frame). A plain Vimma:Blur, with no generation: the keys typed in the
 * frame were never that document's.
 */
export function leaveExtensionFrame(frame: CanonicalBrowsingContext) {
  const up = (c: CanonicalBrowsingContext | null) => (c ? frameAbove(c) : null);
  let bc = up(frame);
  while (bc && !actorFor(bc)) bc = up(bc);
  actorFor(bc)?.sendAsyncMessage("Vimma:Blur", {});
}

/** How many refreshes of the window the parent looks again for the new frame. */
const SETTLE_FRAMES = 30;

/**
 * Tabs still looking for focus in an extension's frame (afterFrameFocus): the refreshes left.
 * One look per tab at a time, so a page that blurs its window over and over starts no more.
 */
const looking: WeakMap<MozBrowser, number> = new WeakMap();

/**
 * Tabs whose status bar was last drawn for focus in an extension's frame: a focus report from a
 * frame with Vimma's actor draws it again (leftExtensionFrame), and no other report does.
 */
const shown: WeakSet<MozBrowser> = new WeakSet();

/**
 * A page's window lost focus (VimmaParent's Vimma:FrameFocus), perhaps to an extension's frame:
 * calls `show` once `browser`'s focused frame is one, so the status bar's mode follows focus
 * into it. The parent's focus manager hears of the new frame through messages of its own, which
 * under load can come after the page's, so it is looked at again on the window's next
 * refreshes, for about half a second at most; a focus that went anywhere else calls nothing.
 */
export function afterFrameFocus(browser: MozBrowser, show: () => void) {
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
 */
export function leftExtensionFrame(browser: MozBrowser) {
  return shown.delete(browser);
}

/**
 * The document (inner window ID) of the extension frame each tab's user made theirs with a key
 * or a press: while focus is in it, it stays theirs for an agent (mcp-drive D13), also while the
 * user only reads it, as a page field the user typed in does (VimmaHost's userInsertDoc).
 */
const userFrames: WeakMap<MozBrowser, number> = new WeakMap();

/** The user's input went to `browser`'s tab: the extension frame focus is in, if any, is theirs. */
export function markUserFrame(browser: MozBrowser) {
  const id = focusedExtensionFrame(browser)?.currentWindowGlobal?.innerWindowId;
  if (id) userFrames.set(browser, id);
}

/** Whether focus is in an extension frame of `browser`'s tab that the user made theirs. */
export function isUserFrame(browser: MozBrowser) {
  const id = focusedExtensionFrame(browser)?.currentWindowGlobal?.innerWindowId;
  return !!id && userFrames.get(browser) === id;
}
