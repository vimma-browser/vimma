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
 * feed, which the text keeps. Removing it alone also removes the line and paragraph separators
 * U+2028 and U+2029; asLines turns those into line feeds first.
 */
export const UNSAFE_IN_LINES =
  // eslint-disable-next-line no-control-regex -- the control characters are what it matches
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/.source;

const UNSAFE_IN_LINES_ALL = new RegExp(UNSAFE_IN_LINES, "g");

/**
 * `text` as multi-line text shown to the user (the built-in agent's window, the agent CLIs' lines
 * and notices): tabs and line feeds kept, the line and paragraph separators U+2028 and U+2029
 * turned into line feeds, and the rest of UNSAFE_IN_LINES removed. The window and the notices
 * draw a separator as nothing, so the words on either side would run together; a line feed is the
 * break the text meant, and one a model or a page could already write.
 */
export const asLines = (text: string) =>
  text.replace(/[\u2028\u2029]/g, "\n").replace(UNSAFE_IN_LINES_ALL, "");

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
