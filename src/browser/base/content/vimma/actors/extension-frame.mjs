/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Whose frame a browsing context is (docs/specs/keyboard-logins.md, decisions 8 and 9;
// docs/security/13-page-modes.md, K17 and K18), read in the parent from the context's document
// principal and never from a report of a page's. Here in actors/ so that the hint collection
// (VimmaActors) can ask it as well as the host (host/extension-frames.mjs re-exports it), since
// actors/ may not import host/ (ADR-026).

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
