## 5. Add-ons and the extension layer (`host/addon-ops.mjs`, `host/login-ops.mjs`)

The add-on picker lists, enables, disables and removes extensions. The extension layer runs an
installed extension's toolbar button or one of its commands, through one function with one set
of checks (`runAddonTarget` in `host/addon-ops.mjs`): `Enter` in the add-on picker, `:addon`,
the command picker (`addons.commands`), the keys of `[addons.keys]` (`addons.run`) and the login
key (`login.fill`) with a password manager add-on all call it. Only the table of password
managers (core `page/logins.mjs`) and the saved-login path (`host/login-ops.mjs`) know about
logins. Specs: [addon-manager](../specs/addon-manager.md),
[keyboard-logins](../specs/keyboard-logins.md) (decision 13). The layer is built behind
`vimma.feature.keyboard_logins` (default `false`).

**Reach:** you only (keys, `:addon`, `:login`, `:addoncommands`, the add-on and command pickers,
and the `[addons.keys]` of your `config.toml`); nothing in it is reachable from pages or agents.
A full-control connection (`vimma-ctl send-keys`) types as your keyboard does (§1).

- A1. Vimma installs an add-on **only** from the setup page (about:vimma-setup), from
  addons.mozilla.org (an https file there with a sha256 hash), after the user marked it, pressed
  `enter` on the content blocker step (spec [setup-v2](../specs/setup-v2.md), behaviour 19) or
  the password manager step (spec [password-storage](../specs/password-storage.md), behaviour 5),
  only an add-on a setup page was shown (`SetupHost.install` takes only a GUID it offered), and
  accepted Firefox's own permission prompt, which Vimma never answers. Only a trusted key or
  click on the page starts it. It never installs an add-on update; an update goes through
  about:addons, where Firefox asks about new permissions.
  [`u_reports_the_update_check`](../../tests/browser/browser_vimma_addons.js),
  [`installs an add-on only from the setup page`](../../tools/security/test/chrome-source.test.ts),
  [`content_blocker_installs_on_enter_with_the_permission_prompt`](../../tests/browser/browser_vimma_setup_v2_essentials.js),
  [`the_password_manager_step_installs_with_the_permission_prompt`](../../tests/browser/browser_vimma_setup_v2_essentials.js),
  [`an AMO result off addons.mozilla.org or without a sha256 hash is dropped`](../../packages/vimma-core/test/setup.test.ts)
- A2. Removal **must** ask y/N, and a y stands only for the add-on and version asked about.
  [`d_removes_after_yes_and_keeps_after_no`](../../tests/browser/browser_vimma_addons.js),
  [`a_stale_yes_removes_nothing`](../../tests/browser/browser_vimma_addons.js)
- A3. System, built-in and hidden add-ons are **never** listed or acted on, by the picker or by
  `:addon name`.
  [`lists_extensions_but_not_system_ones`](../../tests/browser/browser_vimma_addons.js),
  [`:addon never reaches a hidden or system add-on`](../../packages/vimma-core/test/addons.test.ts)
- A4. An extension's command or toolbar button **must** run only from the user's own key,
  command line or picker row in the focused window: `Enter` in the add-on picker, `:addon`,
  `Enter` in the command picker, an `[addons.keys]` binding, and the login key. The target (an
  add-on id with one of its commands, or with its button) comes only from the table of password
  managers, from `config.toml`, from the row the user picked, or from the name the user typed
  after `:addon`, matched through the add-on picker's filter, and **never** from a page, an
  actor message, an agent or the control socket's agent role (spec
  [keyboard-logins](../specs/keyboard-logins.md), decisions 10 and 13, Security and privacy).
  Every call in Vimma's code of an extension's `shortcuts.onCommand` or `triggerAction` goes
  through `runAddonTarget`, which has no caller outside `host/`.
  The one path, with `Enter` in the add-on picker and `:addon`:
  [`runs an extension's button or command only through runAddonTarget, from host/`](../../tools/security/test/chrome-source.test.ts),
  [`colon_addon_and_enter_refuse_a_private_window_for_an_add_on_not_allowed_there`](../../tests/browser/browser_vimma_addons.js),
  [`a_run_whose_tab_changed_during_the_lookup_runs_nothing`](../../tests/browser/browser_vimma_addon_run.js).
  The command picker, whose `Enter` runs the selected row's own id:
  [`a row's id is a target the layer parses back to its command, or to the button`](../../packages/vimma-core/test/addons.test.ts),
  [`enter_runs_a_command_without_a_shortcut`](../../tests/browser/browser_vimma_addon_commands.js),
  [`a_private_window_lists_every_command_and_refuses_one_not_allowed`](../../tests/browser/browser_vimma_addon_commands.js).
  `[addons.keys]`, whose target is fixed when `config.toml` loads:
  [`[addons.keys] binds addons.run with the id and command`](../../packages/vimma-core/test/keymap.test.ts),
  [`an_addons_keys_binding_runs_the_command`](../../tests/browser/browser_vimma_addon_keys.js),
  [`an_addons_keys_binding_opens_the_popup`](../../tests/browser/browser_vimma_addon_keys.js),
  [`a_binding_for_an_add_on_not_installed_says_so`](../../tests/browser/browser_vimma_addon_keys.js),
  [`a_menu_the_command_focuses_after_esc_is_insert_mode`](../../tests/browser/browser_vimma_addon_keys.js).
  The login key:
  [`auto_runs_the_one_known_managers_fill_command`](../../tests/browser/browser_vimma_login_fill_addons.js),
  [`the_command_gets_active_tab`](../../tests/browser/browser_vimma_login_fill_addons.js),
  [`with_the_pref_off_the_key_runs_no_manager`](../../tests/browser/browser_vimma_login_fill_addons.js).
- A5. Before every run the add-on **must** be looked up again by id through the add-on picker's
  filter (A3), and run only while it is enabled; a private window **must** refuse an add-on not
  allowed in private windows, on every path of A4, because calling `onCommand` directly skips
  the key set that Firefox does not install for such an add-on there
  (`ExtensionShortcuts.sys.mjs`). A command the add-on does not declare runs nothing and says so
  (the login key opens the popup instead, A6). The extension gets what its own shortcut would
  give it, and no more: the `commands.onCommand` event or its popup, with `activeTab` on the
  selected tab (spec [keyboard-logins](../specs/keyboard-logins.md), decisions 5 and 6,
  behaviour 13). Firefox gives `activeTab` to the most recent browser window's selected tab at
  the moment of the call, so with no await between the last check and the call the key's window
  **must** still be the most recent one, its selected tab the one of the key, and the running
  extension the one looked up (still allowed there in a private window); otherwise nothing runs
  and the notice asks for the key again. An add-on that is enabled but not running (blocklisted,
  unsigned) runs nothing and says `<name> is not running`.
  [`a disabled add-on is refused`](../../packages/vimma-core/test/addon-run.test.ts),
  [`a private window refuses an add-on not allowed there`](../../packages/vimma-core/test/addon-run.test.ts),
  [`a command the add-on does not declare is refused`](../../packages/vimma-core/test/addon-run.test.ts),
  [`the checks come in the order of the table`](../../packages/vimma-core/test/addon-run.test.ts),
  [`a_disabled_add_on_is_refused`](../../tests/browser/browser_vimma_addon_run.js),
  [`a_private_window_refuses_an_add_on_not_allowed_there`](../../tests/browser/browser_vimma_addon_run.js),
  [`a_system_add_on_is_not_installed`](../../tests/browser/browser_vimma_addon_run.js),
  [`a_command_the_add_on_does_not_declare_is_refused`](../../tests/browser/browser_vimma_addon_run.js),
  [`the_command_gets_active_tab`](../../tests/browser/browser_vimma_addon_run.js),
  [`the_button_opens_the_popup_with_focus`](../../tests/browser/browser_vimma_addon_run.js),
  [`a_disabled_manager_is_refused`](../../tests/browser/browser_vimma_login_fill_addons.js),
  [`a_private_window_refuses_a_manager_not_allowed_there`](../../tests/browser/browser_vimma_login_fill_addons.js),
  [`a_tab_switch_while_auto_reads_the_add_ons_runs_nothing`](../../tests/browser/browser_vimma_login_fill_addons.js).
  A popup the button opens gets the keys from Vimma once its page has loaded and its panel
  stopped resizing (at most 1 s later), only for a press that opens the popup rather than
  closing it, and only while focus in that window is on nothing, so focus the user moved
  elsewhere (the address bar, a picker) **must** stay there.
  [`a_popup_vimma_opens_takes_the_keys_once_loaded`](../../tests/browser/browser_vimma_addon_popup_focus.js),
  [`focus_the_user_moved_while_the_popup_loaded_stays`](../../tests/browser/browser_vimma_addon_popup_focus.js),
  [`a_popup_closed_before_it_loaded_is_left_alone`](../../tests/browser/browser_vimma_addon_popup_focus.js).
- A6. The table of password managers (core `page/logins.mjs`) **must** hold only, for each
  manager, its add-on id, the name of its fill command or none, the short name `config.toml`
  uses, its display name and the add-on version it was read at: Vimma ships no code of a
  manager and **never** reads its vault or storage. An entry chooses which installed add-on the
  login key runs and nothing more, so a stale one can do no harm: a command the installed
  version no longer declares opens the add-on's popup and says
  `<add-on> has no command <name>: opened its popup`. `"auto"` takes a table entry only when
  exactly one is enabled; with two or more it fills nothing and says so (spec
  [keyboard-logins](../specs/keyboard-logins.md), behaviours 2, 6 and 7, decisions 7, 15
  and 20).
  The table and `"auto"`:
  [`holds ids and command names only (decision 7)`](../../packages/vimma-core/test/logins.test.ts),
  [`cannot be changed at run time`](../../packages/vimma-core/test/logins.test.ts),
  [`every entry of the table names the version it was read at`](../../packages/vimma-core/test/logins.test.ts),
  [`auto with two known managers picks none and says so`](../../packages/vimma-core/test/logins.test.ts).
  The login key's use of them:
  [`a_missing_command_opens_the_popup_and_says_so`](../../tests/browser/browser_vimma_login_fill_addons.js),
  [`two_known_managers_fill_nothing_and_say_so`](../../tests/browser/browser_vimma_login_fill_addons.js),
  [`a_named_manager_that_is_not_installed_says_so`](../../tests/browser/browser_vimma_login_fill_addons.js),
  [`fill_command_naming_the_button_or_a_page_action`](../../tests/browser/browser_vimma_login_fill_addons.js).
- A7. With the list of logins of the manager the login key resolves to drawn under the focused
  field, the key labels that list's entries instead of running the manager (spec
  [keyboard-logins](../specs/keyboard-logins.md), behaviour 18 and decision 24). The list
  **must** be a frame embedded in the page whose document's principal is that add-on's, read
  in the parent from the browsing context (`isEmbeddedExtensionFrame` and the principal's
  `addonPolicy.id`), in the field's document or one around it; a frame of another add-on, a
  web page's frame and the page's own elements are **never** labelled by the key. The page's
  process reports only rectangles for it (`Vimma:LoginList`: the focused text field's and those
  of the frames the parent names), which the parent checks whole (`parseLoginListReply`:
  exactly those keys, at most 16 frames, unique ids, finite rectangles) and judges in core
  (`isLoginList`), so a page that misreports them can only make the key label that manager's own
  frame or not label it. The frame is labelled only while it shows the document whose add-on
  was checked (its `WindowGlobalParent`, read with the check before any reply of the page is
  awaited, and compared again when the reply comes and when the labels are collected), so a page
  that navigates the same frame to another add-on's page in between gets none on it. The labels go only on that frame,
  through the hints actor of K18; a label presses the entry as the user's `f` does, the manager
  is not run, and its extension gets no `activeTab`. The key is the user's own, as in A4; an
  agent never reaches it (M92). Accepted, as for `f` in K18: where the labels are drawn is the
  page's report of the frame's box, so a page can move them over a list of its own and have the
  user press another of the manager's entries than the one they read; those entries are the
  logins the manager offers for this site, and the field shows what was filled.
  [`a frame drawn under the field is its list`](../../packages/vimma-core/test/logins.test.ts),
  [`a frame inside the field, the manager's icon, is not a list`](../../packages/vimma-core/test/logins.test.ts),
  [`a key more anywhere, a text in it, refuses the whole reply`](../../packages/vimma-core/test/logins.test.ts),
  [`the_key_labels_the_managers_list_and_a_label_picks_a_login`](../../tests/browser/browser_vimma_login_list.js),
  [`esc_takes_the_labels_away_and_leaves_the_list`](../../tests/browser/browser_vimma_login_list.js),
  [`another_add_ons_list_is_not_the_managers`](../../tests/browser/browser_vimma_login_list.js),
  [`the_managers_icon_alone_is_no_list`](../../tests/browser/browser_vimma_login_list.js),
  [`with_no_field_focused_the_list_is_not_labelled`](../../tests/browser/browser_vimma_login_list.js),
  [`a_list_the_manager_draws_in_the_top_document_for_a_framed_field`](../../tests/browser/browser_vimma_login_list.js),
  [`a_list_frame_showing_another_document_is_not_labelled`](../../tests/browser/browser_vimma_login_list.js),
  [`rows_that_listen_keep_their_labels_beside_their_buttons`](../../tests/browser/browser_vimma_login_list.js),
  [`a bar across the page just above the field is not its list`](../../packages/vimma-core/test/logins.test.ts).

Allowed without a question, as in about:addons: enable, disable, and private-window access.
