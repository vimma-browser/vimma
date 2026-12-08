/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Firefox's Bookmarks Toolbar (spec: docs/specs/bookmarks-toolbar-hidden.md): Vimma's words for
// its three states, the notices, when the one-time migration hides it, and when to say once
// that the hidden toolbar hides it too.

export type BookmarksToolbarSetting = "shown" | "hidden" | "newtab";
export type BookmarksToolbarVisibility = "always" | "never" | "newtab";

/** `[ui] bookmarks_toolbar`, in the order Tab and the errors list them. */
export const BOOKMARKS_TOOLBAR_SETTINGS = Object.freeze<BookmarksToolbarSetting[]>([
  "shown",
  "hidden",
  "newtab",
]);

/** Firefox's own value of `browser.toolbars.bookmarks.visibility` for each word. */
const VISIBILITY = Object.freeze({ shown: "always", hidden: "never", newtab: "newtab" });

export function visibilityFor(setting: BookmarksToolbarSetting): BookmarksToolbarVisibility {
  return VISIBILITY[setting];
}

/**
 * @param visibility the pref's value
 * @returns null for a value Firefox does not define
 */
export function settingFor(visibility: string): BookmarksToolbarSetting | null {
  const found = Object.entries(VISIBILITY).find(([, v]) => v === visibility);
  return found ? (found[0] as BookmarksToolbarSetting) : null;
}

/** Decision 7: said once, when an upgraded profile's toolbar is hidden. */
export const MIGRATION_NOTICE =
  "bookmarks toolbar hidden: ctrl+b shift+b opens your bookmarks; " +
  ":bookmarkstoolbar show brings it back";

const NOTICES = Object.freeze({
  always: "bookmarks toolbar shown",
  never: "bookmarks toolbar hidden",
  newtab: "bookmarks toolbar shown on new tabs",
});

/**
 * Behaviour 6: what a change made through Vimma says. While config.toml sets the key, the next
 * start applies it again (decision 4), so the notice says the change lasts until then. While
 * Firefox's toolbar is hidden (its default, toolbar-toggle decision 3), the bookmarks toolbar
 * hides with it (decision 8), so a notice that shows it says how to show the toolbar too.
 * @param visibility the pref's value after the change
 * @param configured `[ui] bookmarks_toolbar`, null when unset
 * @param options Firefox's toolbar is hidden
 */
export function bookmarksToolbarNotice(
  visibility: string,
  configured: BookmarksToolbarSetting | null,
  { toolbarHidden = false }: { toolbarHidden?: boolean } = {},
) {
  const key = visibility in NOTICES ? (visibility as BookmarksToolbarVisibility) : "always";
  const text = NOTICES[key];
  const said = configured ? `${text} (config.toml sets "${configured}"; until restart)` : text;
  return toolbarHidden && key !== "never" ? `${said}; the toolbar is hidden: :toolbar show` : said;
}

/**
 * Decision 7: an upgraded profile that shows the toolbar has it hidden once. A profile without
 * a user value already has the hidden default; with the config key set, the key decides.
 * @param state `userValue`: the pref's user value, null without one
 */
export function needsMigration({
  migrated,
  configured,
  userValue,
}: {
  migrated: boolean;
  configured: BookmarksToolbarSetting | null;
  userValue: string | null;
}) {
  return !migrated && configured === null && userValue !== null && userValue !== "never";
}

/** Decision 8, changed for issue #1399: said once, when the hidden toolbar hides what config.toml
 * shows. */
export const TOOLBAR_NOTICE =
  "bookmarks toolbar hidden with the toolbar: :toolbar show shows both; " +
  '[ui] toolbar = "shown" in config.toml keeps them';

/**
 * Decision 8, changed for issue #1399: config.toml shows the bookmarks toolbar but leaves
 * `[ui] toolbar` out, so the hidden default (toolbar-toggle decision 3) hides it too. Said once:
 * a `[ui] toolbar` line, either value, is a choice made knowing both. Not while the toolbar is
 * shown (`:toolbar show` earlier in the session), where it would be wrong.
 * @param state `configured`: `[ui] bookmarks_toolbar`, null when unset
 */
export function needsToolbarNotice({
  noticed,
  configured,
  toolbarSet,
  toolbarHidden,
}: {
  noticed: boolean;
  configured: BookmarksToolbarSetting | null;
  toolbarSet: boolean;
  toolbarHidden: boolean;
}) {
  const shows = configured === "shown" || configured === "newtab";
  return !noticed && !toolbarSet && toolbarHidden && shows;
}
