/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Firefox's navigation toolbar and Bookmarks Toolbar, and Vimma's status bar, from Vimma's keys
// and the command line (docs/specs/toolbar-toggle.md, docs/specs/bookmarks-toolbar-hidden.md,
// docs/specs/statusbar-hide.md): each sets the state for every window and says which in the
// notice.

import { bookmarksToolbarNotice } from "../core/bookmarks-toolbar.mjs";
import { BookmarksToolbar } from "../ui/bookmarks-toolbar.mjs";
import { StatusBar } from "../ui/statusbar.mjs";
import { Toolbar } from "../ui/toolbar.mjs";
import { BROWSER_KEYS, runKey } from "./browser-ops.mjs";

import type {
  parseBookmarksToolbarCommand,
  parseStatusbarCommand,
  parseToolbarCommand,
} from "../core/cmdline.mjs";
import type { WindowState } from "./VimmaHost.sys.mjs";

/**
 * `ctrl+b u`, `:toolbar [show|hide]` (docs/specs/toolbar-toggle.md decisions 1, 2): one state
 * for every window (the pref); the notice says which, through the polite live region.
 */
export function setToolbar(s: WindowState, command: ReturnType<typeof parseToolbarCommand>) {
  s.notice.hide();
  if (command.kind === "refuse") {
    s.notice.show(command.text, { error: true });
    return;
  }
  const hidden = command.kind === "toggle" ? !Toolbar.hidden : command.kind === "hide";
  Toolbar.setHidden(hidden);
  s.notice.show(hidden ? "toolbar hidden" : "toolbar shown");
}

/**
 * Firefox's Bookmarks Toolbar (docs/specs/bookmarks-toolbar-hidden.md): one state for every
 * window. Without a word, Firefox's own toggle (its ctrl+shift+b handler, between "always" and
 * "never"); a word sets that state. The notice says which, and "until restart" while
 * config.toml sets the key (decision 4).
 */
export function setBookmarksToolbar(
  s: WindowState,
  command: ReturnType<typeof parseBookmarksToolbarCommand>,
) {
  s.notice.hide();
  if (command.kind === "refuse") {
    s.notice.show(command.text, { error: true });
    return;
  }
  if (command.kind === "set") BookmarksToolbar.set(command.setting);
  else if (!runKey(s.win, BROWSER_KEYS["browser.bookmarks_toolbar"])) return;
  s.notice.show(
    bookmarksToolbarNotice(BookmarksToolbar.visibility, BookmarksToolbar.configured, {
      toolbarHidden: Toolbar.hidden,
    }),
  );
}

/**
 * `toggle_statusbar`, `:statusbar [always|auto]` (docs/specs/statusbar-hide.md behaviour 8,
 * decisions 11 and 13): the pref every window observes, never config.toml, so the state lasts
 * until a restart or a changed `[statusbar] show` line.
 */
export function setStatusbar(s: WindowState, command: ReturnType<typeof parseStatusbarCommand>) {
  s.notice.hide();
  if (command.kind === "refuse") {
    s.notice.show(command.text, { error: true });
    return;
  }
  const setting =
    command.kind === "set" ? command.setting : StatusBar.setting === "auto" ? "always" : "auto";
  StatusBar.setting = setting;
  s.notice.show(`status bar: ${setting}`);
}
