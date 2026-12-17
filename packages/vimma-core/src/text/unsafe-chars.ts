/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The character classes that keep text from a page, an agent or an add-on from hiding or
 * reordering part of a line the user reads, written once (#2399). Each is exported as the source
 * of a bracketed class, so that each caller builds its own expression with its own quantifier
 * and flags: a shared expression with the `g` flag keeps a `lastIndex` between calls to `test()`.
 * test/unsafe-chars.test.ts checks every class against the literals the callers wrote before.
 */

/**
 * What one line shown to the user must not hold: the C0 controls, DEL and the C1 controls (line
 * breaks and tabs among them), the line and paragraph separators U+2028 and U+2029, and
 * Unicode's Bidi_Control set (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069), which
 * could make the line read in another order than it is stored.
 */
export const UNSAFE_TO_SHOW =
  // eslint-disable-next-line no-control-regex -- the control characters are what it matches
  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/.source;

/**
 * What multi-line text shown to the user must not hold: UNSAFE_TO_SHOW but the tab and the line
 * feed, which the text keeps, and the line and paragraph separators U+2028 and U+2029. Those two
 * break a line rather than reorder it, so they stay with the line feed, as they did before this
 * class was shared; whether they should go or become line feeds is an open question (#2399).
 */
export const UNSAFE_IN_LINES =
  // eslint-disable-next-line no-control-regex -- the control characters are what it matches
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.source;

/** The C0 controls, DEL and the C1 controls: characters that draw nothing or break the line. */
// eslint-disable-next-line no-control-regex -- the control characters are what it matches
export const C0_C1_CONTROLS = /[\u0000-\u001f\u007f-\u009f]/.source;

/**
 * `text` as a URL parser reads it before the scheme (WHATWG URL): without tabs and line breaks
 * anywhere, and without the C0 controls and spaces it starts with. The two replacements give the
 * same result in either order: tab, line feed and carriage return are C0 controls themselves, so
 * the leading run ends at the same character whether they were removed first or not.
 */
export const asParsedUrl = (text: string) =>
  // eslint-disable-next-line no-control-regex -- leading C0 controls are what the parser strips
  text.replace(/[\t\n\r]/g, "").replace(/^[\u0000- ]+/, "");
