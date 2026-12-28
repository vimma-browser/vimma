/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Firefox's Bookmarks Toolbar (spec: docs/specs/bookmarks-toolbar-hidden.md). Its state is
// Firefox's own pref, `browser.toolbars.bookmarks.visibility`, hidden ("never") by default in
// firefox-branding.js. This module applies `[ui] bookmarks_toolbar` and `:bookmarkstoolbar`
// words to every window, hides it once in a profile upgraded from before that default, and knows
// what config.toml sets, for the notices. Every change goes through
// CustomizableUI.setToolbarVisibility: open windows read the pref only on a location change.

import {
  TOOLBAR_NOTICE,
  migrationNotice,
  needsMigration,
  needsToolbarNotice,
  visibilityFor,
} from "../core/bookmarks-toolbar.mjs";

import type { BookmarksToolbarSetting } from "../core/bookmarks-toolbar.mjs";

const lazy = {} as Lazy<"CustomizableUI">;
ChromeUtils.defineESModuleGetters(lazy, {
  CustomizableUI: "moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs",
});

export const VISIBILITY_PREF = "browser.toolbars.bookmarks.visibility";
/** Decision 7: set once the upgrade check has run, so a later choice stands. */
export const MIGRATED_PREF = "vimma.ui.bookmarksToolbar.migrated";
/** Decision 8, changed for issue #1399: set once the hidden-toolbar notice was said. */
export const TOOLBAR_NOTICED_PREF = "vimma.ui.bookmarksToolbar.toolbarNoticed";
const TOOLBAR_ID = "PersonalToolbar";

/** `[ui] bookmarks_toolbar` in force; null when unset */
let configured: BookmarksToolbarSetting | null = null;
/** the value last applied; undefined: none */
let applied: BookmarksToolbarSetting | null | undefined;

export const BookmarksToolbar = {
  /** The pref's value: "always", "never" or "newtab". */
  get visibility() {
    return Services.prefs.getStringPref(VISIBILITY_PREF, "never");
  },

  /** What config.toml sets, for the notice's "until restart"; null when it sets nothing. */
  get configured() {
    return configured;
  },

  /** Shows or hides it in every window, and keeps that for later windows and restarts. */
  set(setting: BookmarksToolbarSetting) {
    const value = visibilityFor(setting);
    // The pref first: with no window open, setToolbarVisibility persists nothing.
    Services.prefs.setStringPref(VISIBILITY_PREF, value);
    lazy.CustomizableUI.setToolbarVisibility(TOOLBAR_ID, value);
  },

  /**
   * Each config ConfigHost applies (decision 4): the first one runs the upgrade check; the key
   * is applied when it changed from the last config's, so a `:bookmarkstoolbar` lasts until a
   * restart or an edit of that line. Left out, the pref stays as it is.
   * @param say  the polite notice
   * @param how  how the notice says to open the bookmarks panel: the keymap's howToRun of
   *   toggle_bookmarks (docs/specs/unbind-all.md behaviour 11)
   */
  configure(
    setting: BookmarksToolbarSetting | null,
    say: (text: string) => void,
    how: string | null,
  ) {
    if (applied === undefined) this.migrate(setting, say, how);
    configured = setting;
    if (setting === applied) return;
    applied = setting;
    if (setting) this.set(setting);
  },

  /**
   * Decision 7: a profile that showed the toolbar before it was hidden by default has it
   * hidden once, with a notice; the pref records that this ran.
   * @param setting  `[ui] bookmarks_toolbar`
   * @param how  as configure's
   */
  migrate(
    setting: BookmarksToolbarSetting | null,
    say: (text: string) => void,
    how: string | null,
  ) {
    const migrated = Services.prefs.getBoolPref(MIGRATED_PREF, false);
    const userValue = Services.prefs.prefHasUserValue(VISIBILITY_PREF)
      ? Services.prefs.getStringPref(VISIBILITY_PREF)
      : null;
    if (!migrated) Services.prefs.setBoolPref(MIGRATED_PREF, true);
    if (!needsMigration({ migrated, configured: setting, userValue })) return;
    this.set("hidden");
    say(migrationNotice(how));
  },

  /**
   * Decision 8, changed for issue #1399: config.toml shows it, but the hidden default toolbar
   * hides it too, as it does after an upgrade from the shown default. Said once; the pref
   * records it once it was shown, so a later start or edit says nothing.
   * @param setting  `[ui] bookmarks_toolbar`
   * @param toolbar  config.toml has a `[ui] toolbar` line; Firefox's toolbar is hidden now
   * @param say  whether the notice showed
   */
  noticeHiddenToolbar(
    setting: BookmarksToolbarSetting | null,
    { toolbarSet, toolbarHidden }: { toolbarSet: boolean; toolbarHidden: boolean },
    say: (text: string) => boolean,
  ) {
    const noticed = Services.prefs.getBoolPref(TOOLBAR_NOTICED_PREF, false);
    if (!needsToolbarNotice({ noticed, configured: setting, toolbarSet, toolbarHidden })) return;
    if (say(TOOLBAR_NOTICE)) Services.prefs.setBoolPref(TOOLBAR_NOTICED_PREF, true);
  },
};
