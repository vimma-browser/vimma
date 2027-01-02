/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The closed set of actions. Single source of truth for the dispatcher, config validation,
 * `prefix+?`, the `:` completion list and docs/bindings.md (`npm run gen-docs`).
 *
 * `name` is the config name used in `[keys]` (Herdr style, snake_case); `id` is the dotted
 * identifier the host executes and that `[modal.*]` tables may use. Several names can share an
 * `id` with different `arg`s (select_tab_1..9 → tab.goto with arg 1..9).
 */

export interface ActionDef {
  name: string;
  id: string;
  group: string;
  description: string;
  arg?: number;
  aliases?: readonly string[];
  /** the key after it is its character (`f x`), not a binding */
  takesChar?: boolean;
  /** a `:` binding's command line (docs/specs/firefox-keys.md decision 5) */
  line?: string;
  /**
   * an `[addons.keys]` binding's add-on and its command, or null for its toolbar button
   * (docs/specs/keyboard-logins.md behaviour 12)
   */
  addon?: { id: string; command: string | null };
}

const defs: ActionDef[] = [];

function group(
  group: string,
  rows: Array<[name: string, id: string, description: string, extra?: Partial<ActionDef>]>,
) {
  for (const [name, id, description, extra] of rows) {
    defs.push(Object.freeze({ name, id, group, description, ...extra }));
  }
}

function numbered(
  name: string,
  id: string,
  describe: (n: number) => string,
): Array<[string, string, string, Partial<ActionDef>]> {
  return Array.from({ length: 9 }, (_, i) => [
    `${name}_${i + 1}`,
    id,
    describe(i + 1),
    { arg: i + 1 },
  ]);
}

group("Help", [
  ["show_keybinds", "help.show", "Show all bindings (filter with /)"],
  ["help_close", "help.close", "Close the bindings overlay"],
  ["help_filter", "help.filter", "Filter the bindings overlay"],
  // Issue #1686: no default key; `:messages`, as Vim's.
  ["messages", "notice.messages", "List the window's last notices with their time (:messages)"],
  // docs/specs/agent-help.md behaviours 4 and 5: no default key; `:guide [words]` and
  // `:help <words>`, behind vimma.feature.agent_help.
  [
    "guide",
    "help.guide",
    "The guide: its contents, or the section that matches the words (:guide)",
  ],
]);

group("Tabs", [
  ["new_tab", "tab.new", "New tab"],
  // docs/specs/new-tab-place.md decision 6: no default key; whatever `[tabs] new_tab` says.
  ["new_tab_after", "tab.new_after", "New tab right after this one"],
  ["new_tab_before", "tab.new_before", "New tab right before this one"],
  ["next_tab", "tab.next", "Next tab (with a count: go to tab N)"],
  ["previous_tab", "tab.previous", "Previous tab"],
  ...numbered("select_tab", "tab.goto", (n) => `Jump to tab ${n} in this workspace`),
  // docs/specs/next-view.md: a split is one stop. No default key yet (decision 11).
  ["next_view", "tab.next_view", "Next view: a tab alone or a whole split (a count: view N)"],
  ["previous_view", "tab.previous_view", "Previous view: a tab alone or a whole split"],
  ...numbered("select_view", "tab.goto_view", (n) => `Show view ${n} in this workspace`),
  ["rename_tab", "tab.rename", "Rename tab"],
  ["close_tab", "tab.close", "Close tab"],
  // Issue #2842: no default key. Only the closed-tab record goes; the browsing history stays.
  [
    "close_tab_forget",
    "tab.close_forget",
    "Close the tab, left out of the closed tabs: restore_tab cannot bring it back",
  ],
  // docs/specs/firefox-keys.md decision 3: Firefox's tab keys, by name.
  ["select_last_tab", "tab.goto_last", "Jump to the last tab in this workspace"],
  ["alternate_tab", "tab.alternate", "The tab you used before this one; again toggles back"],
  ["move_tab_left", "tab.move_left", "Move the tab left"],
  ["move_tab_right", "tab.move_right", "Move the tab right"],
  // Issue #2356: no default key; with a count, `3<key>` is `:tabmove 3`.
  ["move_tab_to", "tab.move_to", "Move the tab to place N (:tabmove N; $, +N, -N; a count: N)"],
  ["restore_tab", "tab.restore", "Reopen the last closed tab"],
  // Issue #2842: no default key; `:tabduplicate`.
  [
    "duplicate_tab",
    "tab.duplicate",
    "Open the tab again right after it, with its history (:tabduplicate)",
  ],
  // docs/specs/tab-sleep.md decision 15: no default key; `:sleep` and `z` in the side panel.
  ["sleep_tabs", "tab.sleep", "Put this workspace's tabs to sleep (:sleep; :sleep all, :sleep N)"],
  // Issue #2357: no default key, as sleep_tabs; `:wake`.
  ["wake_tabs", "tab.wake", "Load this workspace's sleeping tabs (:wake; :wake all, :wake N)"],
  // docs/specs/drop.md decision 3: no default key; a `:drop <url>` binding names the site.
  ["drop_tab", "tab.drop", "Go to the tab showing a URL, else open it (:drop pattern [url])"],
  // docs/specs/tab-line.md: the tab line's labels, and the line itself.
  [
    "tabline_hint",
    "tabline.hint",
    "Jump to a tab by its label in the tab line (with a count: tab N)",
  ],
  ["toggle_tabline", "tabline.toggle", "Show / hide the tab line"],
]);

group("Panes", [
  ["split_vertical", "pane.split_vertical", "Split right"],
  ["split_horizontal", "pane.split_horizontal", "Split down"],
  ["focus_pane_left", "pane.focus_left", "Focus pane to the left"],
  ["focus_pane_down", "pane.focus_down", "Focus pane below"],
  ["focus_pane_up", "pane.focus_up", "Focus pane above"],
  ["focus_pane_right", "pane.focus_right", "Focus pane to the right"],
  // docs/specs/pane-order.md decision 8: no default key.
  ["next_pane", "pane.next", "Focus the next pane, in reading order"],
  ["previous_pane", "pane.previous", "Focus the previous pane, in reading order"],
  ["swap_pane_left", "pane.swap_left", "Swap with pane to the left"],
  ["swap_pane_down", "pane.swap_down", "Swap with pane below"],
  ["swap_pane_up", "pane.swap_up", "Swap with pane above"],
  ["swap_pane_right", "pane.swap_right", "Swap with pane to the right"],
  ["zoom", "pane.zoom", "Zoom pane"],
  // docs/specs/zoom-next-pane.md design decision 1.
  ["zoom_next", "pane.zoom_next", "Zoom the next pane, keeping the zoom"],
  ["zoom_previous", "pane.zoom_previous", "Zoom the previous pane, keeping the zoom"],
  // Issue #2460: named after tmux's break-pane, since the tab stays open. The old name, close_pane,
  // still works in a config and on the command line.
  [
    "break_pane",
    "pane.close",
    "Take the pane out of the split (its tab stays open); the last pane closes the tab",
    { aliases: ["close_pane"] },
  ],
  ["resize_mode", "pane.resize_mode", "Resize mode"],
  ["resize_exit", "pane.resize_exit", "Leave resize mode"],
  ["resize_narrower", "pane.resize_narrower", "Make pane narrower"],
  ["resize_wider", "pane.resize_wider", "Make pane wider"],
  ["resize_taller", "pane.resize_taller", "Make pane taller"],
  ["resize_shorter", "pane.resize_shorter", "Make pane shorter"],
  // docs/specs/tiling-layouts.md
  ["new_pane", "pane.new", "New pane, along the longer side"],
  ["next_layout", "pane.next_layout", "Next layout"],
  ["select_layout", "pane.select_layout", "Apply a layout preset by name (:layout name)"],
  ["layout_even_horizontal", "pane.layout_even_horizontal", "Layout: all side by side"],
  ["layout_even_vertical", "pane.layout_even_vertical", "Layout: all stacked"],
  ["layout_main_vertical", "pane.layout_main_vertical", "Layout: main pane left, rest stacked"],
  ["layout_main_horizontal", "pane.layout_main_horizontal", "Layout: main pane on top, rest below"],
  ["layout_tiled", "pane.layout_tiled", "Layout: a grid"],
  ["layout_dwindle", "pane.layout_dwindle", "Layout: a spiral (dwindle)"],
  // docs/specs/multiple-splits.md decision 13: several splits per workspace.
  ["split_picker", "pane.split_picker", "Split picker: show one of the workspace's splits"],
  ["next_split", "pane.next_split", "Show the next split"],
  ["previous_split", "pane.previous_split", "Show the previous split"],
]);

group("Workspaces", [
  ["next_workspace", "workspace.next", "Next workspace"],
  [
    "previous_workspace",
    "workspace.previous",
    "Previous workspace",
    { aliases: ["prev_workspace"] },
  ],
  ["last_workspace", "workspace.last", "Previous workspace you were in; again toggles back"],
  ["switch_workspace", "workspace.switch", "Switch to a workspace by name or number"],
  ["workspace_picker", "workspace.picker", "Workspace picker"],
  ["new_workspace", "workspace.new", "New workspace"],
  // Issue #2674: no default key; `:wsnew` without a name.
  ["new_workspace_unnamed", "workspace.new_unnamed", "New workspace named ws-1, ws-2, …"],
  ["rename_workspace", "workspace.rename", "Rename workspace"],
  ["close_workspace", "workspace.close", "Close workspace"],
  [
    "move_to_workspace",
    "workspace.move_tab",
    "Move the tab to another workspace (reopens it there)",
  ],
  [
    "route_rules",
    "workspace.route",
    "Routing rules: list them; :route add [workspace], :route move",
  ],
  // docs/specs/private-workspace.md: Firefox's private window, as a workspace.
  [
    "private_workspace",
    "workspace.private",
    "Private workspace (a private window); again goes back",
  ],
  // docs/specs/temporary-containers.md: a tab with cookies of its own, deleted when it closes.
  [
    "temporary_tab",
    "workspace.temporary_tab",
    "New tab in a new temporary container (deleted when its last tab closes)",
  ],
  // Decision 14 (since changed): ctrl+b enter's pane, its tab in a new temporary container.
  ["temporary_pane", "workspace.temporary_pane", "New pane in a new temporary container"],
]);

group("Navigation", [
  // docs/specs/tab-search.md: the goto picker is tab search.
  ["goto_picker", "goto.picker", "Tab search: every tab, every window, recently closed"],
  ["toggle_sidebar", "sidebar.toggle", "Open / close the side panel"],
  // docs/specs/toolbar-toggle.md: Firefox's navigation toolbar, in every window.
  ["toggle_toolbar", "toolbar.toggle", "Show / hide the toolbar (URL bar and add-on buttons)"],
  ["show_toolbar", "toolbar.show", "Show the toolbar"],
  ["hide_toolbar", "toolbar.hide", "Hide the toolbar (the address bar shows when focused)"],
  // docs/specs/statusbar-hide.md behaviour 8, decision 13: no default key, `:statusbar` runs it.
  ["toggle_statusbar", "statusbar.toggle", "Show / hide the status bar"],
  ["scroll_down", "scroll.down", "Scroll down"],
  ["scroll_up", "scroll.up", "Scroll up"],
  ["scroll_left", "scroll.left", "Scroll left"],
  ["scroll_right", "scroll.right", "Scroll right"],
  ["scroll_half_down", "scroll.half_down", "Scroll half a page down"],
  ["scroll_half_up", "scroll.half_up", "Scroll half a page up"],
  ["scroll_top", "scroll.top", "Scroll to top"],
  ["scroll_bottom", "scroll.bottom", "Scroll to bottom"],
  // docs/specs/scroll-area.md: which panel the scroll keys move.
  ["scroll_area_next", "scroll.area_next", "Scroll keys: next scroll area (a count: the Nth)"],
  ["scroll_area_prev", "scroll.area_prev", "Scroll keys: previous scroll area"],
  ["history_back", "history.back", "Go back"],
  ["history_forward", "history.forward", "Go forward"],
  ["reload", "page.reload", "Reload page"],
  ["open_url", "page.open", "Open a URL or search in this tab"],
  ["url_up", "page.url_up", "Go up a level in the URL path"],
  ["url_root", "page.url_root", "Go to the site's root"],
  ["focus_urlbar", "urlbar.focus", "Focus the address bar, its text selected"],
]);

group("Page", [
  ["yank_url", "page.yank_url", "Copy the page's URL"],
  // Issue #2842: no default keys, as duplicate_tab.
  ["yank_title", "page.yank_title", "Copy the page's title"],
  ["yank_markdown", "page.yank_markdown", "Copy a Markdown link to the page: [title](url)"],
  ["open_clipboard", "page.open_clipboard", "Open the clipboard's URL or search in this tab"],
  [
    "open_clipboard_tab",
    "page.open_clipboard_new_tab",
    "Open the clipboard's URL or search in a new tab",
  ],
  ["focus_input", "page.focus_input", "Focus the first text field (with a count: the Nth)"],
  ["view_source", "page.view_source", "View the page's source in a new tab"],
  // docs/specs/local-text-files.md behaviour 11: no default key; `:viewsource <path>`.
  ["view_source_file", "file.view_source", "View a local file's source in a new tab"],
  // docs/specs/page-suggestions.md: ArrowDown and ArrowUp in an open suggestion list.
  ["suggestion_next", "page.suggestion_next", "Next suggestion in an open list"],
  ["suggestion_prev", "page.suggestion_prev", "Previous suggestion in an open list"],
  // docs/specs/keyboard-logins.md behaviour 1 and decision 14: gl and prefix+s (defaults.ts).
  ["login_fill", "login.fill", "Fill the login form from your password manager (:login)"],
]);

// docs/specs/firefox-keys.md decision 3: Firefox's own features on Firefox's keys, each running
// what Firefox's key ran (host/browser-ops.mts).
group("Browser", [
  ["new_window", "window.new", "New window"],
  ["close_window", "window.close", "Close the window"],
  ["restore_window", "window.restore", "Reopen the last closed window"],
  ["quit", "app.quit", "Quit (asks first)"],
  // docs/specs/m6a-updater.md: no default key; :update.
  ["check_updates", "app.update_check", "Check for a newer Vimma"],
  // docs/specs/m6a-updater.md §5: no default key; :restart. Tabs come back, private ones close.
  ["restart", "app.restart", "Restart Vimma; an installed update applies"],
  // docs/specs/whats-new.md behaviour 4: no default key; `:whatsnew`, behind its feature pref.
  ["whats_new", "app.whats_new", "What changed in the releases since the one you last ran"],
  // docs/specs/tutor.md behaviour 2: no default key; `:tutor [N]`.
  ["tutor", "app.tutor", "The tutorial: learn the keys by pressing them (:tutor)"],
  // Issue #2533: no default keys; `:bug`, `:feature` and `:version`.
  ["report_bug", "app.report_bug", "Open the bug report form and copy a redacted report (:bug)"],
  ["request_feature", "app.request_feature", "Open the feature request form (:feature)"],
  ["version", "app.version", "Show Vimma's and Firefox's versions; enter copies them (:version)"],
  ["reload_hard", "page.reload_hard", "Reload, bypassing the cache"],
  ["stop_loading", "page.stop", "Stop loading the page"],
  ["firefox_command", "firefox.command", "Run a Firefox command or key by its id (:firefox)"],
  ["go_home", "page.home", "Go to the home page"],
  ["page_zoom_in", "page.zoom_in", "Zoom the page in"],
  ["page_zoom_out", "page.zoom_out", "Zoom the page out"],
  ["page_zoom_reset", "page.zoom_reset", "Reset the page's zoom"],
  ["toggle_fullscreen", "window.fullscreen", "Full screen, or leave it"],
  ["save_page", "page.save", "Save the page"],
  ["print_page", "page.print", "Print the page"],
  ["downloads", "browser.downloads", "Downloads (the Library)"],
  // docs/specs/downloads.md decision 2.
  [
    "downloads_picker",
    "downloads.picker",
    "Downloads picker: open, show in folder, pause, retry, remove",
  ],
  // docs/specs/download-notifications.md decision 9: no default keys; :downloadopen, :downloadshow.
  ["download_open_last", "downloads.open_last", "Open the last finished download (:downloadopen)"],
  [
    "download_show_last",
    "downloads.show_last",
    "Show the last finished download in its folder (:downloadshow)",
  ],
  ["addons_manager", "browser.addons", "Add-ons manager (about:addons)"],
  // m1-cmdline (Since changed): `:settings [pane]`; an open Settings tab is reused.
  ["settings", "browser.settings", "Firefox Settings (about:preferences), or a pane by name"],
  ["history_library", "browser.history", "History (the Library)"],
  ["bookmarks_library", "browser.bookmarks", "Bookmarks (the Library)"],
  ["mute_tab", "tab.mute", "Mute or unmute the tab"],
  ["picture_in_picture", "page.picture_in_picture", "Picture-in-Picture"],
  ["reader_view", "page.reader_view", "Reader View"],
  ["screenshot", "page.screenshot", "Take a screenshot"],
  ["clear_history", "browser.clear_history", "Clear recent history"],
  // docs/specs/firefox-keys.md decision 16: the rest of Firefox's keys, on Firefox's chords.
  ["web_search", "browser.search", "Web search (the address bar's search)"],
  ["about_processes", "browser.processes", "Process manager (about:processes)"],
  ["bookmark_all_tabs", "browser.bookmark_all_tabs", "Bookmark all tabs"],
  ["toggle_bookmarks_toolbar", "browser.bookmarks_toolbar", "Show / hide the bookmarks toolbar"],
  ["open_tabs_sidebar", "browser.sidebar_tabs", "Firefox sidebar: tabs from other devices"],
  ["toggle_firefox_sidebar", "browser.sidebar", "Show / hide Firefox's sidebar"],
  ["switch_text_direction", "browser.text_direction", "Switch a text field's direction"],
  ["caret_browsing", "browser.caret_browsing", "Caret browsing (asks first)"],
]);

// The DevTools keys, exactly as in Firefox (docs/specs/firefox-keys.md, open question 5).
group("Developer tools", [
  ["devtools", "devtools.toggle", "Open / close the developer tools"],
  ["browser_toolbox", "devtools.browser_toolbox", "Browser Toolbox"],
  ["browser_console", "devtools.browser_console", "Browser Console"],
  ["responsive_design", "devtools.responsive_design", "Responsive Design Mode"],
  ["devtools_inspector", "devtools.inspector", "Developer tools: Inspector"],
  ["devtools_console", "devtools.console", "Developer tools: Web Console"],
  ["devtools_debugger", "devtools.debugger", "Developer tools: Debugger"],
  ["devtools_network", "devtools.network", "Developer tools: Network"],
  ["devtools_style_editor", "devtools.style_editor", "Developer tools: Style Editor"],
  ["devtools_performance", "devtools.performance", "Developer tools: Performance"],
  ["devtools_storage", "devtools.storage", "Developer tools: Storage"],
  ["devtools_accessibility", "devtools.accessibility", "Developer tools: Accessibility"],
  ["devtools_dom", "devtools.dom", "Developer tools: DOM"],
]);

group("Hints", [
  ["follow_link", "hint.follow", "Follow link"],
  ["follow_link_new_tab", "hint.follow_new_tab", "Follow link in new tab"],
  ["follow_link_new_tab_fg", "hint.follow_new_tab_fg", "Follow link in new tab and switch to it"],
  ["focus_element", "hint.element", "Focus a text block: v selects it, y copies it"],
  // docs/specs/pdf-mode.md decisions 16 and 21: zathura's F and c; c is bound in the PDF viewer.
  ["show_link_target", "hint.show_target", "Show a link's target without following it"],
  ["copy_link_target", "hint.copy_target", "Copy a link's target"],
  // docs/specs/hover.md decisions 1 and 5: the page shows what it shows under the mouse.
  ["hover_element", "hint.hover", "Hover an element: show what the page shows under the mouse"],
  ["hover_release", "hover.release", "End the hover"],
  ["hint_cancel", "hint.cancel", "Leave hint mode"],
]);

// docs/specs/element-focus.md decision 7: the keys of the ELEMENT mode a chosen block is in.
group("Element focus", [
  ["element_visual", "element.visual", "Select the focused block in copy mode"],
  ["element_visual_line", "element.visual_line", "Select the focused block's lines in copy mode"],
  ["element_yank", "element.yank", "Copy the focused block's text"],
  ["element_parent", "element.parent", "Focus the block around this one"],
  ["element_child", "element.child", "Focus back down, or the first block inside"],
  ["element_next", "element.next", "Focus the next block"],
  ["element_prev", "element.prev", "Focus the previous block"],
]);

group("Find", [
  ["find_forward", "find.forward", "Search in page"],
  ["find_backward", "find.backward", "Search backwards in page"],
  ["find_next", "find.next", "Next match"],
  ["find_previous", "find.previous", "Previous match"],
  // docs/specs/live-grep.md: the text of every tab in the workspace, as Telescope's live_grep.
  ["live_grep", "grep.open", "Live grep: search the text of the workspace's tabs"],
  ["grep_next", "grep.next", "Next result of the last live grep"],
  ["grep_previous", "grep.previous", "Previous result of the last live grep"],
  ["grep_resume", "grep.resume", "Live grep again with the last query (:grep)"],
]);

group("Modes", [
  ["normal_mode", "mode.normal", "Back to normal mode"],
  ["insert_mode", "mode.insert", "Insert mode: focus the last-used input"],
  ["copy_mode", "mode.visual", "Copy mode with only a caret (caret browsing)"],
  // Issue #2748: Vim's v and V start a selection; ctrl+b [ enters with a caret only, as tmux.
  ["copy_mode_select", "mode.visual_select", "Copy mode with a selection started at the caret"],
  ["copy_mode_line", "mode.visual_line", "Copy mode with the caret's line selected"],
  ["command_line", "command.open", "Command line"],
  ["command_cancel", "command.cancel", "Close the command line"],
]);

group("Copy mode", [
  ["caret_left", "caret.left", "Move caret left"],
  ["caret_down", "caret.down", "Move caret down"],
  ["caret_up", "caret.up", "Move caret up"],
  ["caret_right", "caret.right", "Move caret right"],
  ["caret_word_forward", "caret.word_forward", "Move caret a word forward"],
  ["caret_word_backward", "caret.word_backward", "Move caret a word back"],
  ["caret_line_start", "caret.line_start", "Move caret to the start of the line"],
  ["caret_line_end", "caret.line_end", "Move caret to the end of the line"],
  ["caret_top", "caret.top", "Move caret to the top of the page"],
  ["caret_bottom", "caret.bottom", "Move caret to the bottom of the page"],
  ["caret_word_end", "caret.word_end", "Move caret to the end of the word"],
  ["caret_prev_word_end", "caret.word_end_backward", "Move caret to the previous word's end"],
  ["caret_bigword_next", "caret.bigword_forward", "Move caret to the next WORD (by spaces)"],
  ["caret_bigword_back", "caret.bigword_backward", "Move caret to the WORD's start"],
  ["caret_bigword_end", "caret.bigword_end", "Move caret to the end of the WORD"],
  ["caret_first_char", "caret.first_nonblank", "Move caret to the line's first non-blank"],
  ["caret_para_back", "caret.paragraph_backward", "Move caret to the paragraph's start"],
  ["caret_para_next", "caret.paragraph_forward", "Move caret to the paragraph's end"],
  [
    "caret_find_forward",
    "caret.find_forward",
    "Find a character forward on the line",
    { takesChar: true },
  ],
  [
    "caret_find_backward",
    "caret.find_backward",
    "Find a character backward on the line",
    { takesChar: true },
  ],
  [
    "caret_till_forward",
    "caret.till_forward",
    "Till a character forward on the line",
    { takesChar: true },
  ],
  [
    "caret_till_backward",
    "caret.till_backward",
    "Till a character backward on the line",
    { takesChar: true },
  ],
  ["caret_find_repeat", "caret.find_repeat", "Repeat the last f, F, t or T"],
  ["caret_find_reverse", "caret.find_repeat_reverse", "Repeat the last find, reversed"],
  ["toggle_selection", "selection.toggle", "Start or drop a selection at the caret"],
  ["line_selection", "selection.line", "Start or drop a line-wise selection"],
  ["swap_selection_ends", "selection.swap", "Swap the selection's ends"],
  ["select_inner_word", "selection.inner_word", "Select the word at the caret"],
  ["select_a_word", "selection.a_word", "Select the word at the caret and its spaces"],
  ["select_inner_block", "selection.inner_block", "Select the text block at the caret"],
  ["select_a_block", "selection.a_block", "Select the block at the caret; again: its parent"],
  ["yank_selection", "selection.yank", "Copy selection and leave copy mode"],
  ["yank_lines", "selection.yank_lines", "Copy the selection's whole lines and leave"],
  // docs/specs/copy-link-url.md decision 1: one action in copy, element and normal mode.
  ["yank_link", "link.yank", "Copy the URL of the link at the caret, selection or focus"],
]);

group("Side panel", [
  ["panel_down", "panel.down", "Next row (4j: four rows)"],
  ["panel_up", "panel.up", "Previous row (3k: three rows)"],
  ["panel_first", "panel.first", "First row"],
  ["panel_last", "panel.last", "Last row; with a count, that row (12G)"],
  ["panel_half_down", "panel.half_down", "Down half the rows shown"],
  ["panel_half_up", "panel.half_up", "Up half the rows shown"],
  [
    "panel_open",
    "panel.open",
    "Apply the marks (the marked tabs become the panes), then go to the selected row (4 Enter: row 4)",
  ],
  [
    "panel_close",
    "panel.close",
    "End the range, clear or restore the marks, or close the side panel",
  ],
  ["panel_close_tab", "panel.close_tab", "Close the selected tab; the panel stays open"],
  ["panel_mark", "panel.mark", "Mark or unmark the selected tab or bookmark"],
  ["panel_visual", "panel.visual", "Start a range of rows to mark, or mark it"],
  [
    "panel_move_tab",
    "panel.move",
    "Move the selected row's tab to a workspace (picker); in bookmarks, move to a folder",
  ],
  // docs/specs/tab-sleep.md Behaviour 12: `z`, "zzz".
  ["panel_sleep", "panel.sleep", "Put the selected tab, or the marked tabs, to sleep"],
  // No default key (docs/specs/close-active-tab.md decision 1): a user binds it, as ctrl+w;
  // after the bound keys, as the row numbers below are.
  [
    "panel_close_active_tab",
    "panel.close_active_tab",
    "Close the tab the window shows, not the highlighted row's; the panel stays open",
  ],
  // Unbound since counts came to the panel (docs/specs/side-panel-counts.md): last, so the
  // help overlay lists the keys that work first. `4 Enter` does what `panel_select_4` did.
  ...numbered("panel_select", "panel.select", (n) => `Select row ${n}`),
]);

group("Bookmarks", [
  ["toggle_bookmarks", "bookmarks.toggle", "Open / close the bookmarks panel"],
  ["add_bookmark", "bookmark.add", "Bookmark this page (folders/title files it in folders)"],
  // docs/specs/bookmark-open.md: no default key; :bookmarkopen / :bookmarktab take a title.
  ["open_bookmark", "bookmark.open", "Open a bookmark by title (picker; runs a bookmarklet)"],
  ["open_bookmark_tab", "bookmark.open_tab", "Open a bookmark by title in a new tab (picker)"],
  // docs/specs/bookmark-folder-open.md decision 14: no default key; a `:` binding names a folder.
  [
    "open_bookmark_folder",
    "bookmark.open_folder",
    "Pick from one bookmark folder and its subfolders (:bookmarkfolder path)",
  ],
  [
    "open_bookmark_folder_tabs",
    "bookmark.open_folder_tabs",
    "Open every bookmark of a folder as tabs (:bookmarkfoldertabs path)",
  ],
  ["bookmarks_collapse", "bookmarks.collapse", "Bookmarks: close the folder, or go to its parent"],
  ["bookmarks_expand", "bookmarks.expand", "Bookmarks: open the folder or the bookmark"],
  [
    "bookmarks_open_tab",
    "bookmarks.open_tab",
    "Bookmarks: open in a background tab (a folder or the marked: all)",
  ],
  // docs/specs/bookmark-folder-open.md behaviour 9: `w`, free in [modal.panel] (decision 7).
  [
    "bookmarks_workspace",
    "bookmarks.open_in_workspace",
    "Bookmarks: open the marked, or this row, in a workspace (picker)",
  ],
  ["bookmarks_vsplit", "bookmarks.open_vsplit", "Bookmarks: open in a split right"],
  ["bookmarks_hsplit", "bookmarks.open_hsplit", "Bookmarks: open in a split below"],
  ["bookmarks_add", "bookmarks.add", "Bookmarks: add this page here (a/b/ makes folders)"],
  ["bookmarks_folder", "bookmarks.add_folder", "Bookmarks: add a folder here"],
  ["bookmarks_rename", "bookmarks.rename", "Bookmarks: rename"],
  ["bookmarks_move", "bookmarks.move", "Bookmarks: move to a folder"],
  ["bookmarks_delete", "bookmarks.delete", "Bookmarks: delete (asks y/N)"],
  ["bookmarks_yank", "bookmarks.yank", "Bookmarks: copy the URL"],
  ["bookmarks_filter", "bookmarks.filter", "Bookmarks: filter"],
]);

group("Config", [
  ["reload_config", "config.reload", "Reload config"],
  ["edit_config", "config.edit", "Open config.toml in a tab"],
  // docs/specs/first-run-setup.md decision 14: no default key; `:setup`.
  ["setup", "setup.open", "Open the first-run setup (add-ons, search engine)"],
  // docs/specs/theme-appearance.md: no default key; `:theme dark|light|system`.
  ["theme_appearance", "theme.appearance", "Built-in theme: dark, light or the system's (:theme)"],
  // docs/specs/site-unbind-command.md: no default key; `:siteunbind` and `:sitebind`.
  ["site_unbind", "site.unbind", "Give keys to this site's page (:siteunbind)"],
  ["site_bind", "site.bind", "Give keys back to Vimma on this site (:sitebind)"],
]);

// docs/specs/addon-manager.md
// docs/specs/vimma-mcp.md: AI agents, confined to the agent workspace. `:mcp on|off|forget`;
// prefix+shift+a answers the waiting question (decision 14); `:control on <minutes>` (29 D).
// docs/specs/builtin-agent.md B13: prefix+i opens the built-in agent's window, as `:agent` does.
group("Agents", [
  ["agent_chat", "agent.command", "Built-in agent: open its chat window (:agent)"],
  ["mcp_command", "mcp.command", "Agents (MCP): :mcp on, off or forget"],
  ["agent_prompt", "mcp.answer", "Answer the waiting agent request (none: revoke grants)"],
  ["control_command", "control.command", "Full control for a while: :control on <minutes>, off"],
  // docs/specs/agent-apis.md behaviour 26: no default key; `:api`, behind its feature pref.
  ["api_command", "api.command", "APIs for agents: list the services (:api), :api refresh <name>"],
  // docs/specs/recorded-apis.md: no default key; `:api record`. Its own row, so a help filter for
  // "record" finds it.
  ["api_record", "api.record", "Record a site's own requests as an API for agents (:api record)"],
]);

group("Add-ons", [
  ["addon_picker", "addons.picker", "Add-on picker: popup, options, on/off, remove, update"],
  ["addon_popup", "addons.popup", "Open an add-on's popup by name (:addon name)"],
  // docs/specs/keyboard-logins.md behaviour 11: no default key.
  ["addon_commands", "addons.commands", "Picker of every add-on's commands (:addoncommands)"],
]);

// docs/specs/site-permissions.md: no default key, only `:site`.
group("Site", [
  ["site_permissions", "site.permissions", "Site permissions picker: allow, block, reset (:site)"],
]);

// docs/specs/popup-blocked.md: the pop-up blocked bar's options, from the keyboard.
group("Pop-ups", [
  ["popup_picker", "popups.picker", "Blocked pop-ups: open one, allow the site, settings"],
]);

// docs/specs/pdf-mode.md: zathura's keys in the PDF viewer, bound in [modal.pdf] where normal mode
// leaves the key free (decision 21); the others are commands, by their names.
group("PDF viewer", [
  ["pdf_next_page", "pdf.next_page", "Next page (with a count: that many pages)"],
  ["pdf_previous_page", "pdf.previous_page", "Previous page (with a count: that many pages)"],
  ["pdf_first_page", "pdf.first_page", "First page; with a count, that page (12gg, :12)"],
  ["pdf_last_page", "pdf.last_page", "Last page; with a count, that page (12G)"],
  ["pdf_page_top", "pdf.page_top", "Top of the current page"],
  ["pdf_page_bottom", "pdf.page_bottom", "Bottom of the current page"],
  ["pdf_screen_down", "pdf.screen_down", "Scroll a screen down"],
  ["pdf_zoom_in", "pdf.zoom_in", "Zoom in by 10 % (with a count: that many steps)"],
  ["pdf_zoom_out", "pdf.zoom_out", "Zoom out by 10 % (with a count: that many steps)"],
  ["pdf_zoom_set", "pdf.zoom_set", "Zoom to 100 %; with a count, that percent (150=)"],
  ["pdf_fit_page", "pdf.fit_page", "Fit the whole page, also after a resize"],
  ["pdf_fit_width", "pdf.fit_width", "Fit the page's width, also after a resize"],
  ["pdf_dual_page", "pdf.dual_page", "Two pages side by side, or one (:dual)"],
  ["pdf_first_page_alone", "pdf.first_page_alone", "Two pages: the first alone, or paired"],
  ["pdf_single_page", "pdf.single_page", "One page at a time, or scrolling"],
  ["pdf_rotate", "pdf.rotate", "Rotate the pages 90 degrees clockwise (:rotate; a count: n times)"],
  ["pdf_presentation", "pdf.presentation", "Presentation mode, or leave it (:present)"],
  ["pdf_outline", "pdf.outline", "Open the outline (table of contents) in a panel"],
  // Decision 11: marks in memory, per document.
  ["pdf_mark_set", "pdf.mark_set", "Set a mark here: m and a letter or digit", { takesChar: true }],
  [
    "pdf_mark_go",
    "pdf.mark_go",
    "Go back to a mark: ' and its letter or digit",
    { takesChar: true },
  ],
]);

// docs/specs/pdf-mode.md decision 10: the outline panel's `index` mode, zathura's index keys.
group("PDF outline", [
  ["index_down", "index.down", "Outline: next entry"],
  ["index_up", "index.up", "Outline: previous entry"],
  ["index_expand", "index.expand", "Outline: expand the entry"],
  ["index_collapse", "index.collapse", "Outline: collapse the entry, or go to its parent"],
  ["index_expand_subtree", "index.expand_subtree", "Outline: expand the entry and all under it"],
  [
    "index_collapse_subtree",
    "index.collapse_subtree",
    "Outline: collapse the entry and all under it",
  ],
  ["index_expand_all", "index.expand_all", "Outline: expand every entry"],
  ["index_collapse_all", "index.collapse_all", "Outline: collapse every entry"],
  ["index_first", "index.first", "Outline: first entry"],
  ["index_last", "index.last", "Outline: last entry"],
  ["index_half_down", "index.half_down", "Outline: down half the entries shown"],
  ["index_half_up", "index.half_up", "Outline: up half the entries shown"],
  ["index_follow", "index.follow", "Outline: go to the entry and close the outline"],
  ["index_close", "index.close", "Outline: close it (in the filter: back to the whole outline)"],
  ["index_filter", "index.filter", "Outline: filter the entries by their titles"],
]);

export const ACTIONS: readonly ActionDef[] = Object.freeze(defs);

const byName = new Map<string, ActionDef>();
const byId = new Map<string, ActionDef[]>();
for (const a of ACTIONS) {
  byName.set(a.name, a);
  for (const alias of a.aliases ?? []) byName.set(alias, a);
  byId.set(a.id, [...(byId.get(a.id) ?? []), a]);
}

/**
 * The one rule for greying out actions the host has not built yet, used by the bindings overlay.
 * Without a set (undefined) every action counts as runnable.
 * @param id action id
 * @param runnable ids the host implements
 */
export function isRunnable(id: string, runnable?: ReadonlySet<string>) {
  return runnable ? runnable.has(id) : true;
}

/**
 * Actions that existed and were removed, by config name and id, with why: a config written before
 * the removal says so instead of suggesting a look-alike action.
 */
const REMOVED: Readonly<Record<string, string>> = Object.freeze({
  // docs/specs/firefox-surfaces-trim.md decision 12.
  ai_chatbot_sidebar: "Firefox's AI chatbot is off in Vimma",
  "browser.sidebar_chatbot": "Firefox's AI chatbot is off in Vimma",
});

/**
 * Why `text` no longer names an action, when it named one that was removed.
 */
export function removedAction(text: string): string | undefined {
  return Object.hasOwn(REMOVED, text) ? REMOVED[text] : undefined;
}

/**
 * Look up by config name (or alias).
 */
export function getAction(name: string): ActionDef | undefined {
  return byName.get(name);
}

/**
 * Resolve a config value: a config name, an alias, or a dotted id that names exactly one action.
 */
export function resolveActionName(text: string): ActionDef | undefined {
  const named = byName.get(text);
  if (named) return named;
  const ids = byId.get(text);
  return ids && ids.length === 1 ? ids[0] : undefined;
}

function editDistance(a: string, b: string) {
  let prev: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
    }
    prev = cur;
  }
  return prev[b.length]!;
}

/**
 * Closest valid action spelling, in the same style (dotted id vs config name) as the input.
 */
export function suggestAction(text: string): string | undefined {
  return closest(text, text.includes(".") ? [...byId.keys()] : [...byName.keys()]);
}

/**
 * The candidate nearest to `text` by edit distance, if it is near enough to be a likely typo.
 * The length difference is a lower bound on the distance, so a candidate it rules out is never
 * measured: a text far longer than every candidate (a megabyte of hostile config) costs one
 * comparison per candidate, not a text-by-candidate table (#196).
 */
export function closest(text: string, pool: Iterable<string>): string | undefined {
  const near = Math.max(2, Math.floor(text.length / 3));
  let best: string | undefined;
  let bestD = Infinity;
  for (const cand of pool) {
    const gap = Math.abs(text.length - cand.length);
    if (gap > near || gap >= bestD) continue;
    const d = editDistance(text, cand);
    if (d < bestD) {
      bestD = d;
      best = cand;
    }
  }
  return bestD <= near ? best : undefined;
}

/**
 * The human label of a dispatched action: the description of the action with its id and arg,
 * else the id itself.
 */
export function describeAction(action: { id: string; arg?: number }): string {
  const def = byId.get(action.id)?.find((a) => a.arg === action.arg);
  return def?.description ?? action.id;
}

/**
 * What the host shows for a bound action it cannot run yet (spec: docs/specs/m2-tab-keys.md).
 */
export function notImplementedText(action: { id: string; arg?: number }): string {
  return `${describeAction(action)}: not implemented yet`;
}
