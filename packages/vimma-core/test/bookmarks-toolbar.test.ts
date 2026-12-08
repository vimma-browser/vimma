// docs/specs/bookmarks-toolbar-hidden.md: the words, the notices, the one-time migration and the
// one-time notice that the hidden toolbar hides it too.
import { describe, expect, test } from "vitest";
import {
  BOOKMARKS_TOOLBAR_SETTINGS,
  MIGRATION_NOTICE,
  TOOLBAR_NOTICE,
  bookmarksToolbarNotice,
  needsMigration,
  needsToolbarNotice,
  settingFor,
  visibilityFor,
} from "../src/ui/bookmarks-toolbar.ts";

describe("Vimma's words and Firefox's values (decision 3)", () => {
  test("shown is always, hidden is never, newtab is newtab, both ways", () => {
    expect(BOOKMARKS_TOOLBAR_SETTINGS).toEqual(["shown", "hidden", "newtab"]);
    expect(visibilityFor("shown")).toBe("always");
    expect(visibilityFor("hidden")).toBe("never");
    expect(visibilityFor("newtab")).toBe("newtab");
    for (const s of BOOKMARKS_TOOLBAR_SETTINGS) expect(settingFor(visibilityFor(s))).toBe(s);
  });

  test("a pref value Firefox does not know reads as null", () => {
    expect(settingFor("sometimes")).toBeNull();
    expect(settingFor("")).toBeNull();
  });
});

describe("notices (Behaviour 6)", () => {
  test("one per state", () => {
    expect(bookmarksToolbarNotice("always", null)).toBe("bookmarks toolbar shown");
    expect(bookmarksToolbarNotice("never", null)).toBe("bookmarks toolbar hidden");
    expect(bookmarksToolbarNotice("newtab", null)).toBe("bookmarks toolbar shown on new tabs");
  });

  test("a state it does not know reads as always", () => {
    expect(bookmarksToolbarNotice("sometimes", null)).toBe("bookmarks toolbar shown");
  });

  test("while config.toml sets the key, the change lasts until restart, and the notice says so", () => {
    expect(bookmarksToolbarNotice("never", "shown")).toBe(
      'bookmarks toolbar hidden (config.toml sets "shown"; until restart)',
    );
    expect(bookmarksToolbarNotice("always", "shown")).toBe(
      'bookmarks toolbar shown (config.toml sets "shown"; until restart)',
    );
  });

  // toolbar-toggle decision 3 (changed 19 Nov 2026): the toolbar is hidden by default, and the
  // bookmarks toolbar hides with it (decision 8), so showing it alone would show nothing.
  test("shown while Firefox's toolbar is hidden, the notice says how to see it", () => {
    const hidden = { toolbarHidden: true };
    expect(bookmarksToolbarNotice("always", null, hidden)).toBe(
      "bookmarks toolbar shown; the toolbar is hidden: :toolbar show",
    );
    expect(bookmarksToolbarNotice("newtab", null, hidden)).toBe(
      "bookmarks toolbar shown on new tabs; the toolbar is hidden: :toolbar show",
    );
    expect(bookmarksToolbarNotice("always", "shown", hidden)).toBe(
      'bookmarks toolbar shown (config.toml sets "shown"; until restart); ' +
        "the toolbar is hidden: :toolbar show",
    );
    expect(bookmarksToolbarNotice("never", null, hidden)).toBe("bookmarks toolbar hidden");
    expect(bookmarksToolbarNotice("always", null, { toolbarHidden: false })).toBe(
      "bookmarks toolbar shown",
    );
  });

  test("the migration notice names the panel and the way back", () => {
    expect(MIGRATION_NOTICE).toBe(
      "bookmarks toolbar hidden: ctrl+b shift+b opens your bookmarks; " +
        ":bookmarkstoolbar show brings it back",
    );
  });
});

describe("needsMigration (decision 7)", () => {
  const base = { migrated: false, configured: null, userValue: "always" };

  test("an unmigrated profile that shows the toolbar is hidden once", () => {
    expect(needsMigration(base)).toBe(true);
    expect(needsMigration({ ...base, userValue: "newtab" })).toBe(true);
  });

  test("not again, not over config.toml, not when nothing shows it", () => {
    expect(needsMigration({ ...base, migrated: true })).toBe(false);
    expect(needsMigration({ ...base, configured: "shown" })).toBe(false);
    expect(needsMigration({ ...base, userValue: "never" })).toBe(false);
    expect(needsMigration({ ...base, userValue: null })).toBe(false);
  });
});

describe("needsToolbarNotice (decision 8, changed for issue #1399)", () => {
  const base = {
    noticed: false,
    configured: "shown" as const,
    toolbarSet: false,
    toolbarHidden: true,
  };

  test("config.toml shows it, leaves [ui] toolbar out, and nothing said it yet: say it", () => {
    expect(needsToolbarNotice(base)).toBe(true);
    expect(needsToolbarNotice({ ...base, configured: "newtab" })).toBe(true);
  });

  test("not again, not with [ui] toolbar set, not when config.toml does not show it", () => {
    expect(needsToolbarNotice({ ...base, noticed: true })).toBe(false);
    expect(needsToolbarNotice({ ...base, toolbarSet: true })).toBe(false);
    expect(needsToolbarNotice({ ...base, configured: "hidden" })).toBe(false);
    expect(needsToolbarNotice({ ...base, configured: null })).toBe(false);
    // `:toolbar show` earlier in the session: both show, so the notice would be wrong.
    expect(needsToolbarNotice({ ...base, toolbarHidden: false })).toBe(false);
  });

  test("the notice names both ways to see it", () => {
    expect(TOOLBAR_NOTICE).toBe(
      "bookmarks toolbar hidden with the toolbar: :toolbar show shows both; " +
        '[ui] toolbar = "shown" in config.toml keeps them',
    );
  });
});
