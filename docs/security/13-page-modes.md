## 13. Page modes (`host/VimmaParent.sys.mts`, `host/VimmaHost.sys.mts`, `host/hint-ops.mts`, `host/edit-keys.mts`)

Whether a key is Vimma's or the page's depends on the tab's mode, which the content actor's focus
reports move. Specs: [m1-actor-insert-scroll](../specs/m1-actor-insert-scroll.md),
[insert-focus](../specs/insert-focus.md), [keyboard-logins](../specs/keyboard-logins.md) (an
extension's frame in a page), [hint-text-filter](../specs/hint-text-filter.md) (the
text of hint targets).

**Reach:** pages, through focus changes in their own frames and in the extension frames they
embed.

Hint mode, its keys, the guard after a filter key's follow (K20) and the one call that sends the
user's activation for a label (M26), is `host/hint-ops.mts`; only `host/VimmaHost.sys.mts`, which
runs it for the user's keys, may import it (`RESTRICTED` in `tools/layering/layers.ts`).

- K1. Only the frame that has focus **may** report focus for a tab, and a report that is not a
  well-formed descriptor **must** be dropped; a report changes only its own tab's mode.
  [`only_the_focused_frame_may_report`](../../tests/browser/browser_vimma_insert_scroll.ts),
  [`malformed_descriptors_are_dropped`](../../tests/browser/browser_vimma_insert_scroll.ts)
- K2. After `i`, `gi` or the login key's focus on a login field (spec
  [keyboard-logins](../specs/keyboard-logins.md), decision 4), a page **must not** turn the
  user's keys into Vimma commands by moving focus: only `Esc` or another top document ends that
  insert (a page restored from the back-forward cache is the same document).
  [`after_i_the_page_moving_focus_off_the_field_keeps_insert`](../../tests/browser/browser_vimma_insert_focus.ts),
  [`after_i_the_page_blurring_the_field_keeps_insert`](../../tests/browser/browser_vimma_insert_focus.ts),
  [`after_gi_the_page_moving_focus_off_the_field_keeps_insert`](../../tests/browser/browser_vimma_insert_focus.ts),
  [`explicit_insert_ends_with_the_page`](../../tests/browser/browser_vimma_insert_focus.ts),
  [`after_the_key_the_page_moving_focus_off_the_field_keeps_insert`](../../tests/browser/browser_vimma_login_fill.ts)
- K3. `i` **must** focus only a field of its own tab: the field the user last used, asked of the
  frame and document that reported it (still in the tab, not discarded, same inner window), which
  focuses only a connected, visible, editable element of that document; otherwise the top frame's
  first field.
  [`i_focuses_the_field_last_used_in_a_cross_origin_frame`](../../tests/browser/browser_vimma_insert_focus.ts),
  [`i_falls_back_to_the_first_field_when_the_last_frame_navigated`](../../tests/browser/browser_vimma_insert_focus.ts),
  [`i_falls_back_to_the_first_field_when_the_last_is_gone`](../../tests/browser/browser_vimma_insert_focus.ts)
- K4. After `Esc`, a page **must not** put the tab back in insert by focusing a field other than
  while it handles the user's input, and a focus report sent before the `Esc` **must not** undo
  it; only the user's next action (a click, a key the page gets, `i`, `gi`, a hint, the login
  key when it focuses a login field or runs a manager, a run of an extension's command or button
  through `runAddonTarget`) or another top document ends this. When a key the page gets (not
  `Esc`) ends it after the hold set aside a focus report, the parent asks the focused frame for
  its focus again, and that report decides the mode as any focus report does, so a field the
  page focused meanwhile takes the keys after that key. Esc's blur may leave focus on a role dialog around
  the focused element instead of the body (insert-focus behaviour 14), only one that can take
  focus and is not editable, and that focus is reported as a recheck, which can only leave
  insert and which the hold never sets aside. A key the user pressed after `Esc`, that a page in a content process handled before the blur
  arrived, keeps the focus it gave (insert-focus behaviour 8), and its
  focus is reported under the same rule. A key typed before `Esc` that such a page has not run
  yet runs before the blur (behaviour 10); focus reports sent meanwhile carry the older blur
  generation and do not undo normal mode. `Esc` in normal mode, which the page has first, also
  ends an insert that a key pressed before it (`gi`) entered before the page's reply, and leaves
  only the insert and focus of `i`, `gi`, the login key or an `[addons.keys]` key pressed after
  it; both are decided from
  the parent's own key order. The login key is ordered the same way: after an `Esc` pressed after
  it, its late answer enters no insert, and takes back the focus it gave its login field, unless
  `i`, `gi` or another login key came after that `Esc` (insert-focus decision 38). Accepted, as
  for `gi`: a key asking for insert pressed after `Esc` and before the page's reply skips that
  `Esc`'s blur and hold, also when it then focuses nothing (`gi` on a page with no field, a login
  key that refuses, an `[addons.keys]` key whose add-on is gone or refused, or whose add-on opens
  only a toolbar popup), so a page's own focus after it can enter insert, as on a page where no `Esc` was pressed. This holds for an uncompromised content process: a report's `user` and
  `gen` fields and `Vimma:Click` come from the content process, so a compromised one can do what
  K1 allows, no more.
  [`after_esc_a_page_refocusing_its_field_stays_in_normal`](../../tests/browser/browser_vimma_insert_focus.ts),
  [`a_run_ends_the_hold_of_esc`](../../tests/browser/browser_vimma_addon_run.ts),
  [`a_menu_the_command_focuses_before_the_page_answered_esc_is_insert_mode`](../../tests/browser/browser_vimma_addon_keys.ts),
  [`after_esc_the_key_puts_typing_in_the_field`](../../tests/browser/browser_vimma_login_fill.ts),
  [`after_esc_the_key_runs_the_manager_and_its_field_takes_the_keys`](../../tests/browser/browser_vimma_login_fill_addons.ts),
  [`after_esc_on_a_trapping_page_i_click_and_tab_enter_insert`](../../tests/browser/browser_vimma_insert_focus.ts),
  [`esc_right_after_tab_into_a_cross_origin_frame_stays_in_normal`](../../tests/browser/browser_vimma_insert_focus.ts),
  [`tab_right_after_esc_on_a_busy_page_keeps_its_focus`](../../tests/browser/browser_vimma_insert_focus.ts),
  [`tab_right_before_esc_on_a_busy_page_is_blurred`](../../tests/browser/browser_vimma_insert_focus.ts),
  [`a_key_right_after_esc_on_a_busy_page_still_blurs`](../../tests/browser/browser_vimma_insert_focus.ts),
  [`keys_right_before_esc_on_a_busy_page_reach_the_field`](../../tests/browser/browser_vimma_insert_focus.ts),
  [`gi_and_esc_sent_together_end_in_normal`](../../tests/browser/browser_vimma_insert_focus.ts),
  [`esc_and_i_sent_together_end_in_insert`](../../tests/browser/browser_vimma_insert_focus.ts),
  [`esc_and_gi_sent_together_end_in_insert`](../../tests/browser/browser_vimma_insert_focus.ts),
  [`the_key_and_esc_sent_together_end_in_normal`](../../tests/browser/browser_vimma_login_fill.ts),
  [`the_key_and_esc_sent_together_from_insert_end_in_normal`](../../tests/browser/browser_vimma_login_fill.ts),
  [`esc_and_the_key_sent_together_end_in_insert`](../../tests/browser/browser_vimma_login_fill.ts),
  [`the_key_and_esc_sent_together_end_in_normal`](../../tests/browser/browser_vimma_login_fill_addons.ts),
  [`a_key_the_page_gets_after_esc_types_on_in_the_field_it_refocused`](../../tests/browser/browser_vimma_insert_focus.ts),
  [`esc_esc_closes_a_dialog_that_listens_on_itself`](../../tests/browser/browser_vimma_insert_focus.ts),
  [`esc_in_an_editable_dialog_leaves_no_editable_focus`](../../tests/browser/browser_vimma_insert_focus.ts),
  [`esc_in_a_dialog_on_an_always_site_stays_in_normal`](../../tests/browser/browser_vimma_insert_focus.ts),
  [`a_field_the_dialog_hands_focus_to_takes_the_keys_after_a_page_key`](../../tests/browser/browser_vimma_insert_focus.ts)
- K5. Vim's text-field keys ([key-handling-batch](../specs/key-handling-batch.md) § 2) **must**
  act only on a key the user pressed, in insert mode or in a focused chrome field, and in a page
  only after the page left the key alone. `ctrl+j` and `ctrl+m` press a trusted `Enter` from the
  parent (`actors/enter-key.mts`, a `TextInputProcessor`), which Firefox routes to the focused
  element as a keyboard's `Enter`: it carries no modifier, it is pressed only while the same
  chrome field, or the same `<browser>` and frame, still has focus, a page's reply acts only on
  the `<browser>` it came from (a late reply never edits the tab or pane focused since), and no
  message from a content process can ask for it. The content actor's `Vimma:Edit` **must** run only the three editor commands
  (`INSERT_EDIT_COMMANDS`), never Enter. A compromised content process that claims insert mode
  (K1) gets an `Enter` in place of its own `ctrl+j`, which it could synthesize itself. In insert
  mode `ctrl+j` is also a suggestion key (K6): its `Enter` comes from that key's fallback, after
  the page's reply to the keypress, under K6's checks (and, at the press, still insert mode and
  still the frame that was asked whether its list is open), and never also from the keydown's reply,
  so one `ctrl+j` presses at most one key.
  [`Enter is no editor command: the content actor never takes it`](../../packages/vimma-core/test/editable.test.ts),
  [`a_page_that_takes_ctrl_j_keeps_it`](../../tests/browser/browser_vimma_edit_keys.ts),
  [`a_late_reply_presses_no_enter_in_another_tab`](../../tests/browser/browser_vimma_edit_keys.ts),
  [`ctrl_j_m_submit_a_single_line_inputs_form_with_a_trusted_enter`](../../tests/browser/browser_vimma_edit_keys.ts)

- K6. `ctrl+n` and `ctrl+p`, and `ctrl+j` and `ctrl+k` beside them, in a page's suggestion list
  ([page-suggestions](../specs/page-suggestions.md)) **must** press `ArrowDown` or `ArrowUp` only
  for a key the user pressed in insert mode, only after the page left it alone, only in the
  `<browser>` the key went to, and only in the frame focused when the page's reply arrives and
  still focused, in the same mode, at the press: a page's late reply neither presses a key in,
  nor runs the chord's other binding for, the tab or pane focused since, and `Esc` meanwhile
  stops both. The key comes from the parent's `TextInputProcessor` (`actors/enter-key.mts`, as
  for K5's `Enter`), carries no modifier, and is the page's: Vimma's own key handling skips it,
  so it neither completes a Vimma sequence nor runs a binding on an arrow key. The focused frame's actor answers `Vimma:SuggestionsOpen` with one
  boolean computed from its page's own attributes; the parent treats anything but `true` as
  "no list", and no message from a content process can ask for a key. A page, or a compromised
  content process, can at most turn the user's own `ctrl+n` into an arrow key in itself, which it
  could do by handling `ctrl+n`. On macOS, where the focused field would run Cocoa's own
  `ctrl+n` or `ctrl+p` on the keypress, the parent marks the keypress of a suggestion key it sends
  to the page, and the frame's actor keeps a trusted, marked keypress from the field while that
  same test says a list is open: a page can at most keep the user's own key from moving the caret
  in its own field, which it could also do by handling the key. The mark is a chrome-only event
  flag, which page script can neither set nor read; the actor only stops the keypress on its way
  to the field, and neither prevents its default nor makes a key; and the parent reads no mark
  back from a reply. In the address bar the keys press `ArrowDown` or `ArrowUp` only while its
  results show and its field has focus, checked again at the press; the results are Firefox's
  own chrome, so no page takes part in that decision.
  [`suggestionListOpen`](../../packages/vimma-core/test/suggestions.test.ts),
  [`ctrl_n_p_and_ctrl_j_k_move_an_aria_combobox`](../../tests/browser/browser_vimma_page_suggestions.ts),
  [`with_no_list_open_ctrl_j_is_enter_and_ctrl_k_is_the_pages`](../../tests/browser/browser_vimma_page_suggestions.ts),
  [`the_suggestion_keys_move_the_address_bars_results`](../../tests/browser/browser_vimma_page_suggestions.ts),
  [`a_pressed_arrow_key_runs_no_vimma_binding`](../../tests/browser/browser_vimma_page_suggestions.ts),
  [`a_page_that_takes_ctrl_n_keeps_it`](../../tests/browser/browser_vimma_page_suggestions.ts),
  [`a_late_reply_presses_no_arrow_key_in_another_tab`](../../tests/browser/browser_vimma_page_suggestions.ts),
  [`a_hidden_list_left_aria_expanded_is_not_open`](../../tests/browser/browser_vimma_page_suggestions.ts),
  [`the_caret_stays_where_it_was_in_an_open_list`](../../tests/browser/browser_vimma_page_suggestions.ts),
  [`the_caret_stays_where_it_was_in_an_open_contenteditable_list`](../../tests/browser/browser_vimma_page_suggestions.ts)
- K7. The content actor **must** attach only to http, https, file, `about:` and `view-source:`
  documents and Vimma's start page (`VimmaActors.register`); `moz-extension:`, `data:`, `blob:` and
  `chrome:` documents get none and stay in insert, though their `view-source:` forms match. A
  `view-source:` document is Firefox's own rendering of a source as inert markup: no page script
  runs in it, web content cannot navigate to `view-source:` (`URI_DANGEROUS_TO_LOAD`), and it is
  never framed. It loads in the process its inner URI's origin selects: a web page's source in
  that site's process, the source of a parent-process `about:` or `chrome:` page in the parent,
  where the actor already runs for `about:` pages and the start page. Its replies go through the
  same parent checks (K1, `parseHintReply`, `parseGrepReply`). Agents gain no reach from it: the
  agent tools open only http and https (M6), and the document's principal keeps the
  `view-source:` scheme, so every agent check for an http or https page refuses on it.
  [`j_k_G_and_gg_scroll_the_source`](../../tests/browser/browser_vimma_view_source.ts),
  [`f_labels_the_link_in_the_source_and_follows_it`](../../tests/browser/browser_vimma_view_source.ts),
  [`the_actor_reaches_settings_and_the_pdf_viewer_but_not_data_urls`](../../tests/browser/browser_vimma_insert_scroll.ts)
- K8. The scroll keys' target **must** be chosen within the frame's own document, its shadow
  trees included, and a page **must not** be able to make that choice slow: the search of a
  fixed layer over the page (a cookie banner's settings) reads at most 10,000 elements, and a
  layer with nothing to scroll is not searched again for a second. A layer with nothing to scroll
  leaves the keys to the page.
  [`j_scrolls_the_cookie_settings_list_not_the_page_behind`](../../tests/browser/browser_vimma_insert_scroll.ts),
  [`j_scrolls_the_page_past_a_fixed_element_that_is_no_scrolling_layer`](../../tests/browser/browser_vimma_insert_scroll.ts)
- K9. A normal tab **must** have the actor's parent side (`host/VimmaParent.sys.mts`), where
  content-process messages enter the parent process: without it every page report would be
  dropped in silence. It loads from the URL `vimma.js` hands `VimmaActors.register`, which
  **must** refuse, before registering anything, a URL that is not a `host/` system module, and
  `npm run layering` fails on a URL in the tree that names no tracked, packaged module.
  [`a_tabs_focus_report_reaches_the_host_through_the_parent_actor`](../../tests/browser/browser_vimma_security_invariants.ts),
  [`the_parent_actors_url_is_checked_before_it_is_registered`](../../tests/browser/browser_vimma_security_invariants.ts)
- K10. The scroll step a `Vimma:Scroll` message carries (`[scroll] step`) **must** be checked
  again in the child: only an integer from 1 to 2000 CSS pixels is taken, anything else scrolls
  by the default 60.
  [`the_child_ignores_a_step_config_toml_could_not_set`](../../tests/browser/browser_vimma_scroll_step.ts)
- K11. Which keys a site keeps (`[sites."<host>"] unbind`, [site-unbind](../specs/site-unbind.md))
  **must** come only from `config.toml` or the user's `:siteunbind` (K13): the keymap compiles
  them, and no page or content-process message reaches it. The site is the focused `<browser>`'s top document host, and `esc` and the
  prefix **must not** be given to a page.
  [`a_site_unbound_key_reaches_the_page`](../../tests/browser/browser_vimma_site_unbind.ts),
  [`the_same_key_is_vimmas_on_another_site`](../../tests/browser/browser_vimma_site_unbind.ts),
  [`esc_still_leaves_insert`](../../tests/browser/browser_vimma_site_unbind.ts),
  [`a remapped prefix is the one kept`](../../packages/vimma-core/test/site-unbind.test.ts)
- K12. A binding that closes a tab from a text field (`[modal.insert] "<C-w>" = "tab.close"`) or
  from the side panel (`panel.close_active_tab`, [close-active-tab](../specs/close-active-tab.md))
  **must** run only for a key the user pressed: it goes through the dispatcher from the window's
  capture-phase `keydown` listener, and no message from a content process can ask for it. A
  remote page's own key events stay in its content process (process separation), and a page in
  the parent process cannot reach the listener either, because on a chrome window
  `addEventListener` defaults `wantsUntrusted` to false. A page's own `ctrl+w`, dispatched at its
  focused field, closes nothing. A double press on the tab line, under `[ui] tabline_mouse`, is
  the one close that is not a key: it acts only for the user's own press on the chrome element
  (C5 of [chrome UI rendering](06-chrome-ui-rendering.md)).
  [`a_ctrl_w_the_page_dispatches_closes_nothing`](../../tests/browser/browser_vimma_close_active_tab.ts)
- K13. `:siteunbind` and `:sitebind` ([site-unbind-command](../specs/site-unbind-command.md))
  change which keys a site keeps, and with `--save` or `--delete` write `config.toml`, so they
  **must** run only from the user's `:` line or the user's own binding: `vimma_keys` refuses `:`
  and runs neither action (`site.unbind`, `site.bind`), and no page or content-process message
  reaches them or the keys they set. `esc` and the prefix **must not** be given to a page, as
  in K11. The write **must not** touch a `config.toml` with errors, and **must** change nothing
  in it but the one `unbind` list (or the table that list empties): the result is parsed again
  and compared before it is written, through a temporary file renamed over it. A private window
  **must not** save a site to the file; `:sitebind --delete` there may only remove keys from a
  table the file already has, so no host it visits reaches the disk. Keys given until restart
  from a private window stay in memory and apply in every window until restart. The table is
  named after the page's host, which a link chooses, so keys given until restart **must** apply
  to a table of any name, one named like an Object member (`__proto__`, a page at
  `http://__proto__/`) included, and **must not** change a prototype.
  [`neither action is a vimma_keys action, and the : line is refused`](../../packages/vimma-core/test/site-keys.test.ts),
  [`a file with errors is refused, never rewritten`](../../packages/vimma-core/test/site-keys.test.ts),
  [`a_bad_argument_is_refused_and_nothing_changes`](../../tests/browser/browser_vimma_site_unbind_command.ts),
  [`a_config_toml_with_errors_is_never_written`](../../tests/browser/browser_vimma_site_unbind_command.ts),
  [`a_private_window_does_not_save`](../../tests/browser/browser_vimma_site_unbind_command.ts),
  [`a table named __proto__, constructor or toString gets its keys until restart`](../../packages/vimma-core/test/keymap-edges.test.ts)
- K14. Before the macOS private swap shows a window at a new size, it asks the page in each tab
  that window shows whether it has painted at that size (`Vimma:Painted`,
  [private-swap-macos](../specs/private-swap-macos.md)). The message carries no data and the
  parent reads nothing from the reply but its arrival, so a page **must not** be able to do more
  than delay that swap, and by no more than 300 ms: past that the window is shown anyway. A page
  learns nothing it could not already see (its own resize, its window turning active, and its
  paint; a switch dropped during the wait leaves it resized while hidden), and never which window
  is being shown or that the private workspace is involved.
  [`a_page_that_does_not_paint_does_not_hold_the_swap`](../../tests/browser/browser_vimma_private_swap_paint.ts)

- K15. Which scroll area the scroll keys move ([scroll-area](../specs/scroll-area.md)) **must**
  change only through the user: `gs` and `gS`, or a trusted `mousedown` (a real click, or the
  user's `f`, which the actor dispatches from system code). An agent's press is untrusted and
  **must not** move it. Each frame's `Vimma:ScrollAreas` reply **must** be parsed in the parent
  (`parseScrollAreasReply`: finite rects, at most 32 areas and 16 subframes per frame) and a
  malformed one drops that frame; a frame's exact copies of one box count once
  (`SCROLL_AREA_MAX_PER_FRAME` bounds its share of the cycle), and which area is chosen is the
  parent's own record, never a frame's claim. Each frame's answer, to `gs`'s pick too, is bounded
  in time, so a frame that does not answer **must not** hold the tab's scroll keys.
  `Vimma:ScrollAreaChosen` carries one boolean and **must** act only on its own tab: its status
  bar marker, and the choice another document of the tab holds, which a click in any frame ends;
  only that document's existing actor is told, and no other frame is messaged. A compromised
  content process can therefore end the user's choice in its own tab, as a click there would, and
  show the `scroll area` marker while nothing is chosen. A hostile frame can also put its own
  areas, within its visible rect, in the `gs` cycle, and gets focus when the user's `gs` lands on
  one. The marker is a fixed text, so no page text reaches the status bar through it.
  [`a_click_messages_no_frame_but_the_one_holding_a_choice`](../../tests/browser/browser_vimma_scroll_area.ts),
  [`a_frame_that_never_answers_does_not_hold_the_scroll_keys`](../../tests/browser/browser_vimma_scroll_area.ts),
  [`a_frame_that_never_answers_the_pick_does_not_hold_the_scroll_keys`](../../tests/browser/browser_vimma_scroll_area.ts),
  [`a frame's exact copies of one box count once`](../../packages/vimma-core/test/scroll-areas.test.ts),
  [`an_agents_click_in_a_panel_does_not_move_the_target`](../../tests/browser/browser_vimma_scroll_area.ts),
  [`a_click_the_page_dispatches_does_not_move_the_target`](../../tests/browser/browser_vimma_scroll_area.ts),
  [`anything malformed drops the reply`](../../packages/vimma-core/test/scroll-areas.test.ts),
  [`at most a frame's share of areas and subframes is kept`](../../packages/vimma-core/test/scroll-areas.test.ts)
- K16. `gy` ([copy-link-url](../specs/copy-link-url.md)) copies the URLs of links that a content
  process lists (`Vimma:LinkUrls`, and the element focus `links` op), so the parent **must**
  treat that list as untrusted: it reads only an object with an array of at most 100 strings and
  two counts, drops a string over 8,192 characters, removes control and format characters,
  keeps only what `URL.parse` accepts and writes it as the parser serialises it, and drops a
  `javascript:` or `vbscript:` URL again after the child did. Nothing else from the reply reaches the clipboard
  or the status bar. The clipboard is written in the parent, only on the user's key; a page can
  neither start the action nor learn that it ran. `Vimma:LinkUrls` is answered only by a frame
  that has focus, and for copy mode's caret only while copy mode is on there; the element focus
  `links` op is answered only for the block of the current generation, in the document it was
  chosen in. In normal mode, where the selection or the focus can be the page's own, at most one
  link is copied, so a page cannot fill the clipboard with lines of its choosing; a reply that
  arrives after another `gy`, a mode change or a move of the element focus is dropped. `vimma_keys` refuses `link.yank`,
  because the clipboard is the user's.
  [`a malformed or oversized reply copies nothing`](../../packages/vimma-core/test/link-urls.test.ts),
  [`a javascript: URL is dropped, by the frame or again here`](../../packages/vimma-core/test/link-urls.test.ts),
  [`control and format characters are removed before parsing`](../../packages/vimma-core/test/link-urls.test.ts),
  [`malformed_link_messages_are_refused`](../../tests/browser/browser_vimma_copy_link.ts),
  [`normal_mode_gy_copies_only_the_one_link_around_the_selection`](../../tests/browser/browser_vimma_copy_link.ts),
  [`javascript_link_is_not_copied`](../../tests/browser/browser_vimma_copy_link.ts),
  [`each refused group is invalid-args naming the key (M16)`](../../packages/vimma-core/test/agent-keys.test.ts)
- K17. While keyboard focus is in a frame of an extension embedded in a web page, the tab
  **must** be in insert mode: every key but `Esc` and Vimma's global chords reaches the frame,
  so a letter typed in a password manager's menu never runs a Vimma action on the page behind
  it (spec [keyboard-logins](../specs/keyboard-logins.md), behaviour 9 and decision 8). The
  parent decides this from the focused browsing context's principal (an extension's, under a
  top document that is not), each time it reads the tab's mode (`host/extension-frames.mts`),
  and stores no mode, so a page (in an uncompromised content process, as K4) **cannot** claim
  the mode for a frame of its own or keep it after focus leaves the extension's frame. `Esc`
  **must** end it, returning the tab to normal mode and focus to the page, and K4's hold covers
  these frames too: after `Esc`, a script that focuses an extension's frame again does not put
  the tab back in insert until the user's next action (a mouse press in the tab, which the
  chrome window sees before the page; a key the page gets; `i`, `gi`, a hint; a run of an
  extension's command or button) or another top document. The keys go to the extension's document, not to the page embedding it, which
  cannot read them across the origin boundary. Accepted risk: a page can embed an extension's
  web-accessible page and focus it from script; the user's next keys then go to that
  extension's frame until `Esc`, and the status bar shows insert mode. Such a frame counts as
  the user's for an agent (`inUse`, mcp-drive D13) once the user's key or press went to it, or
  came within 5 s before focus moved into it, and stays theirs while they read it; a frame the
  page focused on its own does not hold an agent back. `Vimma:FrameFocus`, which a
  page's actor sends when its window loses focus (the frame has no actor to report its own
  focus), carries nothing; it only makes the status bar read the mode again, at most one look
  per tab at a time. An extension's document in a `<browser>` that a page of the tab holds (an
  add-on's options page inline in about:addons) counts as such a frame of that page: the parent
  walks from the focused context's top through its embedder's window global to the tab's own
  context, and counts it only while the parent process's focused element is that `<browser>`
  (about:addons runs in the parent, whose focus `focusedContentBrowsingContext` does not follow),
  so a click elsewhere in about:addons or `Esc` ends it. A web page cannot make a `<browser>`
  element, so only Firefox's own pages hold one.
  [`focus_in_inline_options_is_insert_and_esc_is_normal`](../../tests/browser/browser_vimma_addon_options_esc.ts),
  [`a_click_on_about_addons_out_of_the_options_page_is_normal`](../../tests/browser/browser_vimma_addon_options_esc.ts),
  [`focus_in_an_extension_frame_is_insert_mode`](../../tests/browser/browser_vimma_extension_frames.ts),
  [`a_letter_reaches_the_frame_and_runs_no_vimma_action`](../../tests/browser/browser_vimma_extension_frames.ts),
  [`esc_returns_to_normal_and_to_the_page`](../../tests/browser/browser_vimma_extension_frames.ts),
  [`a_page_cannot_claim_an_extension_frame`](../../tests/browser/browser_vimma_extension_frames.ts),
  [`a_script_focusing_the_frame_shows_insert`](../../tests/browser/browser_vimma_extension_frames.ts),
  [`focus_leaving_the_frame_by_script_shows_normal`](../../tests/browser/browser_vimma_extension_frames.ts),
  [`after_esc_a_script_focusing_the_frame_stays_in_normal`](../../tests/browser/browser_vimma_extension_frames.ts),
  [`a_frame_the_page_focused_does_not_hold_an_agent_back`](../../tests/browser/browser_vimma_extension_frames.ts),
  [`the_users_frame_stays_theirs_while_they_read_it`](../../tests/browser/browser_vimma_extension_frames.ts)
- K18. The `VimmaFrameHints` actor, a child of its own for `moz-extension:` documents in every
  frame, **must** answer nothing in a top-level document, and the parent **must** ask it only in
  a frame that `isEmbeddedExtensionFrame` names from its own principal and its top's (a frame of
  an extension in a web page), which it reaches only through the page's own frames. It answers
  only two messages from the parent: `VimmaFrameHints:Collect`, whose reply is the targets' rectangles and kinds
  (`click` or `input`) with an index id each, and no text, link address or field value; and
  `VimmaFrameHints:Press`, which presses one target of the last collection. It sends nothing
  unasked and listens to no event (spec [keyboard-logins](../specs/keyboard-logins.md),
  behaviour 10 and decisions 9 and 17). The parent **must** check every reply
  (`parseFrameHintsReply`: exactly those keys, at most 500 targets, unique ids, finite
  rectangles and a known kind; anything more refuses the whole reply), and asks the actor only
  for the user's own `f`, and for the user's login key on a password manager's open list, where
  it asks only that manager's frames under the focused field ([05-add-ons](05-add-ons.md), A7), never for an agent's
  collection (M92) or for a hint action that needs an address or text; no other module names
  the actor. The main content actor still never
  attaches to `moz-extension:` documents (K7). Frame targets carry no text, so a filter of hints
  by their text never reaches them. An element of the frame found only by its listeners, half or more of whose box the
  targets inside it cover, gets no label of its own (`containers`), so a label presses the
  entry and not the root a framework listens on; a row that listens and holds a small button
  keeps its label. Accepted, as for a pointer: a page that hides the
  extension's frame (`opacity: 0` on its own element, or a cover over it) does not hide it from
  the labels, because the frame's place is the page's report of its box and the frame cannot
  see the page's styles; a label over nothing the user can see is the sign of it.
  The press, a label the user typed in chrome, gives the frame the user's activation as a hint
  in a page does (M26); the actor's handler of `VimmaFrameHints:Press` is its only caller of
  `actors/user-gesture.mts`, and `VimmaActors.activateHint` its only sender.
  [`a reply with a text, an address or a value is refused whole`](../../packages/vimma-core/test/frame-hints.test.ts),
  [`one key more on the reply, a target or a rect refuses the whole reply`](../../packages/vimma-core/test/fuzz/frame-hints.fuzz.test.ts),
  [`never throws, and no string of the input but a kind reaches the output`](../../packages/vimma-core/test/fuzz/frame-hints.fuzz.test.ts),
  [`f_labels_the_buttons_in_the_frame`](../../tests/browser/browser_vimma_extension_frames.ts),
  [`a_label_presses_the_button`](../../tests/browser/browser_vimma_extension_frames.ts),
  [`a_label_into_the_frame_after_esc_is_insert`](../../tests/browser/browser_vimma_extension_frames.ts),
  [`the_reply_carries_no_text`](../../tests/browser/browser_vimma_extension_frames.ts),
  [`a_top_level_extension_page_gets_no_labels`](../../tests/browser/browser_vimma_extension_frames.ts),
  [`other_hint_actions_label_nothing_in_the_frame`](../../tests/browser/browser_vimma_extension_frames.ts),
  [`the_key_labels_the_managers_list_and_a_label_picks_a_login`](../../tests/browser/browser_vimma_login_list.ts),
  [`only_the_users_hints_give_user_activation`](../../tests/browser/browser_vimma_security_invariants.ts),
  [`only the parent and child actors name Vimma:ActivateHint and VimmaFrameHints:Press`](../../tools/test/user-activation.test.ts),
  [`only VimmaActors and the frame's own child name the VimmaFrameHints actor`](../../tools/test/user-activation.test.ts).
- K19. While the login wait of M93 is on in a tab, or while focus is in an extension's frame
  (K17), `Esc` in insert mode **must** reach the page before Vimma leaves insert, so that a
  password manager closes a list it draws there on its own `Escape` keydown, and **must** still
  leave insert whatever the page does with the key (spec
  [keyboard-logins](../specs/keyboard-logins.md), behaviour 17 and decision 23). The tab is in
  normal mode from the keydown on, held against the page's own focus as after any `Esc` (K4),
  so the keys after it are Vimma's, the key is not counted as the user acting on the page, and a
  focus the page makes while the key is on its way is the page's, not the user's; the field or
  frame loses focus when the page's reply to the key comes back, or after 5 s
  without one, so a page that takes the key, or focuses a field while it runs it, still ends in
  normal mode with nothing focused; a late reply leaves alone an insert the user entered after
  the `Esc`. When Firefox's own list of the field took that `Esc` (its form fill withholds it
  from the page), Vimma presses another `Escape` for the page after the reply, at most two, from the parent's `TextInputProcessor` (`actors/enter-key.mts`, as K5's `Enter`): with
  no modifier, only while the same `<browser>` has focus, never from a message of a content
  process, and only for a reply to the user's own `Esc` (`BrowserParent::RecvReplyKeyEvent`
  checks a reply against the key it sent). The page then gets an `Escape` that plain Firefox
  keeps from it, after the one that closed Firefox's list. A late reply ends nothing of a newer
  login key. In
  every other insert mode `Esc` stays Vimma's alone, and the address bar's `Esc` is not a
  page's. The page learns only that the user pressed `Esc` in a field of its own, which it sees
  of every other key typed there.
  [`esc_closes_the_managers_list_and_ends_the_wait`](../../tests/browser/browser_vimma_login_guard.ts),
  [`a_page_that_focuses_a_field_on_esc_stays_in_normal_mode`](../../tests/browser/browser_vimma_login_guard.ts),
  [`esc_in_an_extensions_frame_reaches_the_frame_first`](../../tests/browser/browser_vimma_login_guard.ts),
  [`esc_returns_to_normal_and_to_the_page`](../../tests/browser/browser_vimma_extension_frames.ts)
- K20. With `[modal] hint_filter = "text"` ([hint-text-filter](../specs/hint-text-filter.md),
  decision 6) the user's hint collection asks each frame for what its targets say: the content
  actor sends up to 128 code units per target (`Vimma:CollectHints` with `filterTexts`), read
  only for that flag, which the parent sets only for the user's own hint keys, never for an
  agent's collection. The value of a text field, text area, list box or editable region **must
  not** be read: a field gives its placeholder or its labels, and the walk over a text block or
  a target that wraps an editable region skips that region's text. The parent **must** check
  the reply with `parseHintReply` (a string within the bound on each target, or the whole reply
  is dropped) and **must** use the text only to compare with the filter: it is not drawn, logged,
  kept in about:vimma's last keys or a `:bug` report, or exposed on the control socket. The filter
  is matched in the parent, so the keys typed in hint mode reach no content process, and only
  a key press picks a target, so a page that removes targets under the hints cannot make one
  followed. A page does choose what its targets match, `aria-label`, `title` and hidden text
  included, so a filter key may leave one target whose matching text is not drawn and follow
  it; that is a pick of a target on the page the user is on, as a click on it would be, and the
  guard below limits what the next keys do. A filter key is kept in the last keys as `·` (decision 18). An extension's frame
  (K18) still sends no text: its targets match only the empty filter. After a filter key
  follows the last target, the keys typed on within `vimma.hints.textFollowGuardMs` (300 ms) are
  dropped before the dispatcher and the page (decision 10), so the rest of the word neither runs
  as commands on the next page nor goes into the field the pick focused; `Esc`, a chord with a
  modifier and a click end that at once.
  [`a_fields_value_is_not_in_the_reply_and_its_placeholder_is`](../../tests/browser/browser_vimma_hints_text.ts),
  [`no_field_or_editable_text_is_in_the_reply`](../../tests/browser/browser_vimma_hints_text.ts),
  [`the_page_sees_no_key_and_no_mutation`](../../tests/browser/browser_vimma_hints_text.ts),
  [`a_unique_match_is_followed_and_the_guard_swallows_the_rest_of_the_word`](../../tests/browser/browser_vimma_hints_text.ts),
  [`a_unique_field_is_focused_and_the_guarded_keys_are_not_typed_into_it`](../../tests/browser/browser_vimma_hints_text.ts),
  [`esc_and_ctrl_b_end_the_guard`](../../tests/browser/browser_vimma_hints_text.ts),
  [`filter_keys_are_dots_in_the_last_keys_and_digits_are_named`](../../tests/browser/browser_vimma_hints_text.ts),
  [`with_text_filtering_the_frames_targets_get_numbers_and_no_text`](../../tests/browser/browser_vimma_extension_frames.ts),
  [`an_agents_f_still_gets_letter_labels_with_text_filtering`](../../tests/browser/browser_vimma_mcp_follow.ts)
