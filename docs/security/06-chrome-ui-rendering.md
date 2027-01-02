## 6. Chrome UI rendering

Vimma's status bar, pickers, side panel and overlays run with full browser privileges and show
text that pages, add-ons and bookmarks choose.

- C1. Page titles, add-on names, bookmark titles, the downloads picker's file names, hosts,
  verdicts and paths (D1), and the release notes on about:vimma-whatsnew, whose links the page
  builds itself to the project on GitHub only, **must** be set as text (`textContent`),
  **never** parsed as HTML.
  [`page_titles_with_html_stay_text`](../../tests/browser/browser_vimma_security_invariants.ts),
  [`names_with_html_are_text`](../../tests/browser/browser_vimma_addons.ts),
  [`test_names_with_html_stay_text`](../../tests/browser/browser_vimma_downloads.ts),
  [`toggles_in_the_side_panels_slot_one_panel_at_a_time`](../../tests/browser/browser_vimma_bookmarks.ts),
  [`whatsnew_opens_the_page_since_the_seen_version`](../../tests/browser/browser_vimma_whats_new.ts),
  [`never parses strings as HTML: page titles, add-on and bookmark names stay text`](../../tools/security/test/chrome-source.test.ts)
- C2. Chrome code **never** builds code from text (`eval`, `Function`) and **never** starts a
  process, with three exceptions. First, the system's ClamAV scanners, `clamscan` (only
  `/usr/bin/clamscan` or `/usr/local/bin/clamscan`) and `clamdscan` (only `/usr/bin/clamdscan`
  or `/usr/local/bin/clamdscan`), never from a `PATH` search, and only a regular file another
  user (root) owns that the user cannot write, in a folder the user cannot write. They run in
  one call with arguments from three fixed builders (the scan, clamd's scan with `--fdpass`, and
  `--version`), the path after `--` and no shell, on an agent download in the quarantine folder
  (M13; [vimma-mcp](../specs/vimma-mcp.md) decisions 31 g, 43-45). Second, an AppImage's restart
  (UP11): `/bin/sh` (an absolute path) with one fixed script that waits for Vimma's own process
  to exit and then runs `$APPIMAGE` with no arguments, the process id and the path passed as
  positional parameters the script **never** reads as shell text, started from one call site
  only once a quit can no longer be cancelled. Third, an agent CLI the built-in agent runs
  (M55; [builtin-agent-cli](../specs/builtin-agent-cli.md) C2, C4): only the program at the path
  picked in setup, checked before each run, with arguments from one fixed builder
  per CLI, the task on its standard input, no shell, and only when the user sends a task in the
  chat window; its `--version` is the only other call, with that fixed argument, while setup
  lists what a search of `PATH` found, and, for a CLI that has no flag to leave out its other
  MCP servers (Codex), one fixed listing of them (`codex mcp list --json`) right before the
  run, from the same checked path, with no shell and no standard input. On macOS, where an app
  the Dock starts gets launchd's `PATH`, the one shell this exception allows is the login shell
  `$SHELL` names, checked as the CLI's program is, run at most once per session when setup
  searches or a task starts and Vimma's `PATH` is launchd's own, with `-l -i -c` and one fixed command that prints `PATH` between
  two random marks, no standard input and a 10 s limit; nothing of a page, a task or a config
  value reaches its command line. Opening a download or
  showing it in its folder hands a file to the OS too: chrome code **must** ask Firefox for it
  only through `DownloadsCommon.openDownload` and `Download.showContainingDirectory`, only from
  `host/download-ops.mts`, and only on a key the user pressed in the downloads picker (§21), so
  Firefox's executable prompt and Vimma's agent-download rule (M12, the `launchDownload`
  override) are always on the way; it **never** calls `nsIFile.launch`, `nsIFile.reveal`,
  `DownloadUIHelper.loadFileIn`, `launchFile`, the external protocol service or
  `DownloadIntegration.launchDownload` itself, but the agent override's delegation to Firefox's
  own. The downloads picker's `t` shows a finished file in a tab without handing it to the OS,
  under §21 D9: a document that can run scripts only as source, from `host/download-ops.mts`
  alone. Chrome code **never** calls
  native code, with one exception: the owner and mode of a file, read through js-ctypes for
  clamd's socket (M13) and for the agent CLI's checks (M55: the program, `vimma-ctl`, the run
  folder and every folder above each), read with `statx(2)` from `libc.so.6` on Linux and `lstat(2)` from
  `/usr/lib/libSystem.B.dylib` on macOS (`lstat` on arm64, `lstat$INODE64` on x86_64, the same
  144-byte `struct stat`), neither following a symlink, and one link's target for those
  checks, read with `readlink(2)` from the same library, because nsIFile follows a chain of links
  to its end and hides the links between. libSystem is opened by its absolute path,
  which dyld resolves from its shared cache, because for a bare name dyld also searches the
  working directory of a process without the hardened runtime, so a library planted where Vimma
  starts would be loaded. Any other system or architecture, a failed call or a struct of
  another size gives no owner, so clamd is not used and an agent CLI is refused. [`never builds code from text: no eval, Function or sandbox evaluation`](../../tools/security/test/chrome-source.test.ts),
  [`never starts a process, but ClamAV, an AppImage's restart and an agent CLI`](../../tools/security/test/chrome-source.test.ts),
  [`starts an agent CLI only from its checked path, with fixed arguments and no shell`](../../tools/security/test/chrome-source.test.ts),
  [`restarts an AppImage through one fixed script, with its path never shell text`](../../tools/security/test/chrome-source.test.ts),
  [`/bin/sh runs a fixed script; the pid and the path are arguments, never script text`](../../packages/vimma-core/test/restart.test.ts),
  [`starts the AppImage only once the old process has exited, with no arguments`](../../packages/vimma-core/test/restart.test.ts),
  [`never calls native code, but statx, lstat or readlink for a file's owner, mode or link`](../../tools/security/test/chrome-source.test.ts),
  [`opens and reveals downloads only through Firefox's Download, from download-ops`](../../tools/security/test/chrome-source.test.ts),
  [`test_enter_and_o_open_through_launchDownload`](../../tests/browser/browser_vimma_downloads.ts),
  [`test_an_executable_asks_firefoxs_prompt_first`](../../tests/browser/browser_vimma_downloads.ts)
- C3. With Firefox's toolbar hidden ([toolbar-toggle](../specs/toolbar-toggle.md)), the default
  since 19 Nov 2026 (decision 3), the status bar is the only origin indicator: the page reaches
  the window's top, so there is no line of death. The cues below hold with the default, nothing
  set, and `ctrl+b u` reaches the site's identity block and panel.
  [`the_default_hidden_toolbar_keeps_the_security_cues`](../../tests/browser/browser_vimma_toolbar.ts)
- The status bar **must** always show the selected page's real address with its registrable
  domain whole: truncation **never** cuts inside it (the path, then the leftmost labels go
  first), also for a `blob:` or `view-source:` address (the origin it carries), and **never**
  in the middle of an address without a host. A page title **never** takes the address's
  place. The bar's order is: the mode's one-column short form, then the error, `not secure`,
  `private` and in-use cues, then the address, then the rest (the mode's full word, the title,
  the tab position, the workspace). The address takes room only from what comes after it: it
  is cut down to its registrable domain while the rest gives way, and cut further, its domain's
  end as the last resort, rather than push a cue or the mode's short form off the bar. Each cut
  is marked with `…` while there is room for the mark: after the domain when its end or the
  path was cut, and before it only when something before it (the scheme, the leftmost labels)
  was cut, so `example.com/path` cuts to `example.com…`, never to `…example.com…`, which would
  suggest labels the host does not have. At its narrowest the bar keeps the domain's first
  character with its mark (`e…`), and in a single column that character alone (`e`), rather
  than marks alone; only a first character too wide for that (a two-column character needs
  three columns, `例…`) leaves `…` in its place. An about:blank a page opened or controls **must** read
  `about:blank from <the origin that wrote it>`, never nothing. Reader View shows the article's
  own address, as Firefox's address bar and identity block do: the reader renders content it
  fetched from that address. This is safe to show because web content cannot link to
  `about:reader` (no `MAKE_LINKABLE` in Firefox's AboutRedirector.cpp), and the reader loads only
  http, https and file articles. Only an http, https or file article counts (the schemes the reader
  loads); a malformed `about:reader` address shows as it is, and the security cue stays the
  reader page's own, never a lock the reader page does not have.
  [`the URL keeps its registrable domain while the toolbar is hidden`](../../packages/vimma-core/test/statusbar.test.ts),
  [`the_status_bar_keeps_the_registrable_domain`](../../tests/browser/browser_vimma_toolbar.ts),
  [`an_about_blank_a_page_wrote_says_so`](../../tests/browser/browser_vimma_toolbar.ts),
  [`a_blob_page_shows_its_origin`](../../tests/browser/browser_vimma_toolbar.ts),
  [`reader_view_shows_and_yanks_the_article_url`](../../tests/browser/browser_vimma_reader_url.ts),
  [`a_malformed_reader_address_stays_as_it_is`](../../tests/browser/browser_vimma_reader_url.ts),
  [`the_hidden_toolbar_shows_no_lock_and_no_warning_for_the_reader`](../../tests/browser/browser_vimma_reader_url.ts),
  [`an_article_with_credentials_shows_and_copies_none`](../../tests/browser/browser_vimma_reader_url.ts),
  [`an_about_blank_names_its_writer_after_the_opener_leaves`](../../tests/browser/browser_vimma_toolbar.ts),
  [`the security cues outrank the kept URL`](../../packages/vimma-core/test/statusbar.test.ts)
- With `[statusbar] show = "always"`, the default, the bar always shows, as above. With
  `"auto"` ([statusbar-hide](../specs/statusbar-hide.md)) it leaves the layout and is drawn over
  the page's last line, and its hidden state **must** be the exception, decided in core by `statusbarShows`: normal mode,
  no pending keys, no load, no reveal time running and no holding segment. Every other state
  shows the bar, so a new mode or segment shows it until decided otherwise. A config error or
  warning, an alert, `not secure` and the devices in use (while the toolbar is hidden, where the
  bar carries them), the pop-up cue with its keys, a failed or blocked download, a security
  update, the updater's warnings, an agent request that waits and a running recording hold it
  for as long as they are present, read from the bar's whole segment list, never the list
  fitted to the width. Each segment states whether it holds, shows the bar briefly or neither,
  and a title change **never** reveals it. Whenever it shows, it is the same bar, with every
  rule above. The host reads these conditions from the chrome's own state (the host's mode and
  pending keys, the tab's `busy` attribute, the bar's own address), so a page keeps the bar away
  only by doing nothing that loads, focuses or navigates. It shows for the reveal time (twice
  `[ui] notice_ms`) when the window opens, a load ends, the address changes (a fragment and
  `history.pushState` too), another tab, pane, view or workspace is selected, the mode
  returns to normal, or a page leaves its fullscreen. A render that fails leaves the bar shown.
  While it is hidden nothing on screen names the site: the user saw the name on arrival and
  sees it again on the first key that leaves normal mode, and a page can draw an imitation of
  the bar on its own last line until the real one next shows over it. The setting is off by
  default and lives in the user's `config.toml`, which no page reaches (`docs/guide.md` states
  the trade-off). `toggle_statusbar`, which has no default key, and `:statusbar [always | auto]`
  switch every window until a restart or a changed `show` line, by writing the pref and
  **never** the file; only the user's own keys and the full control role reach them: `vimma_keys`
  refuses `statusbar.toggle` and the command line, and the agent role has no command that runs
  either (12, M16). DOM fullscreen hides the bar in both settings, as before, and Firefox's own
  fullscreen warning names the site there. The overlaid bar paints over both panes of a split,
  the side panel and a docked toolbox, and is opaque.
  [`auto hides only in normal mode with nothing pending, loading or held`](../../packages/vimma-core/test/statusbar.test.ts),
  [`every mode but normal shows the bar`](../../packages/vimma-core/test/statusbar.test.ts),
  [`each warning holds the bar`](../../packages/vimma-core/test/statusbar.test.ts),
  [`a held bar stays held when fitting drops the holding segment`](../../packages/vimma-core/test/statusbar.test.ts),
  [`every segment says whether it holds, shows briefly or neither`](../../packages/vimma-core/test/statusbar.test.ts),
  [`no warning, insecure, pending or loading state is ever hidden (property)`](../../packages/vimma-core/test/statusbar.test.ts),
  [`a title change does not start the reveal time`](../../packages/vimma-core/test/statusbar.test.ts),
  [`what a page writes never decides whether the bar shows (property)`](../../packages/vimma-core/test/statusbar.test.ts),
  [`a reveal time that is not a number keeps the bar up`](../../packages/vimma-core/test/statusbar.test.ts),
  [`a_fixed_bar_paints_over_panes_and_the_side_panel`](../../tests/browser/browser_vimma_statusbar_auto.ts),
  [`insert_mode_shows_the_bar_with_the_address`](../../tests/browser/browser_vimma_statusbar_auto.ts),
  [`a_load_and_a_pushstate_show_the_bar_for_the_reveal_time`](../../tests/browser/browser_vimma_statusbar_auto.ts),
  [`selecting_a_tab_shows_the_bar`](../../tests/browser/browser_vimma_statusbar_auto.ts),
  [`not_secure_and_a_config_error_hold_the_bar`](../../tests/browser/browser_vimma_statusbar_auto.ts),
  [`a_private_window_says_private_when_the_bar_shows`](../../tests/browser/browser_vimma_statusbar_auto.ts),
  [`the_overlaid_bar_is_opaque_takes_the_theme_and_has_no_transition`](../../tests/browser/browser_vimma_statusbar_auto.ts),
  [`a_failed_render_shows_the_bar`](../../tests/browser/browser_vimma_statusbar_auto.ts),
  [`the_end_of_a_load_and_leaving_fullscreen_show_the_bar`](../../tests/browser/browser_vimma_statusbar_auto.ts),
  [`the_toggle_and_the_command_switch_every_window`](../../tests/browser/browser_vimma_statusbar_auto.ts),
  [`vimma_keys cannot reach statusbar.toggle`](../../packages/vimma-core/test/agent-keys.test.ts),
  [`the_agent_role_cannot_switch_it`](../../tests/browser/browser_vimma_statusbar_auto.ts)
- It **must** say `not secure` wherever Firefox's address bar would warn (plain http, a
  certificate error page or exception, mixed content), read from the browser's security state,
  never from the hidden address bar, and `private` in a private window.
  [`securityFromState`](../../packages/vimma-core/test/statusbar.test.ts),
  [`not_secure_comes_from_the_browser_state`](../../tests/browser/browser_vimma_toolbar.ts),
  [`the_status_bar_says_not_secure_and_private`](../../tests/browser/browser_vimma_toolbar.ts)
- It **must** say which devices the selected page uses (camera, microphone, screen, location,
  XR, serial; `paused` where Firefox says so), the cues the hidden address bar and tab strip
  carried. It does not cover background tabs or the other pane of a split (only the selected
  tab is read, and the tab strip is hidden), nor Firefox's camera and microphone grace period
  after a stream ends; on Linux the desktop's global WebRTC indicator still shows background
  capture.
  [`sharing: devices in use while the toolbar is hidden`](../../packages/vimma-core/test/statusbar.test.ts),
  [`the_status_bar_shows_camera_and_mic_in_use`](../../tests/browser/browser_vimma_toolbar.ts)
- A permission prompt **must** hang from its own icon in the address bar, next to the site's
  identity and address, as with the toolbar shown (the prompt bar), and **never** open
  unanchored: if its icon cannot be revealed, the toolbar comes back first. The minimal bar for
  typing an address shows no identity; the status bar above is the origin indicator then. Pop-up
  windows **must** keep their read-only address bar.
  [`a_permission_prompt_hangs_from_its_icon`](../../tests/browser/browser_vimma_toolbar.ts),
  [`the_identity_panel_shows_the_site_identity`](../../tests/browser/browser_vimma_toolbar.ts),
  [`a_failed_reveal_for_a_prompt_shows_the_toolbar`](../../tests/browser/browser_vimma_toolbar.ts),
  [`exclusions`](../../tests/browser/browser_vimma_toolbar.ts)
- `[ui] urlbar_position` ([urlbar-position](../specs/urlbar-position.md)) places the minimal
  bar only, at the top, in the centre of the window or resting on the status bar, as a box over
  the page. The prompt bar and the full toolbar **never** move: the moving rules match the
  minimal size alone, and every
  panel anchored in the address bar outside the typed text (a permission prompt, a passkey or
  security key prompt, the site's identity panel) asks for the prompt size before Firefox picks
  its anchor, so it hangs from its icon at the top; one that opens while the moved field has
  focus moves the bar to the top, with the field still focused, until it closes. A doorhanger
  whose own anchor is outside the toolbar and hidden asks for the prompt size too, because
  Firefox then falls back to an icon in the address bar, and in search mode the minimal bar's
  engine icon is one, in the middle of the window or at its foot. While the toolbar is hidden the
  field and its suggestions **must never** cover the status bar, in any position, so the origin
  indicator stays whole while an address is typed: at the bottom the box ends on the bar's top
  edge, with its shadow clipped there, it rises above any question or line open at the foot, and
  the suggestions open upward, and under `[statusbar] show = "auto"` the field is insert
  mode, so the bar shows while it is open. Pop-up windows,
  customize mode, F11 and DOM fullscreen, taskbar tabs and mini windows sit outside every rule
  of the hidden toolbar and keep Firefox's own bar. The field opens only on the user's own key or
  command, and a page could already draw a fake field anywhere over itself.
  [`a_prompt_moves_the_bar_to_the_top_and_back`](../../tests/browser/browser_vimma_urlbar_position.ts),
  [`a_prompt_anchored_outside_the_bar_opens_at_the_top`](../../tests/browser/browser_vimma_urlbar_position.ts),
  [`the_identity_panel_shows_the_site_identity`](../../tests/browser/browser_vimma_toolbar.ts),
  [`bottom_rests_on_the_status_bar_and_opens_upward`](../../tests/browser/browser_vimma_urlbar_position.ts),
  [`the_status_bar_is_never_covered`](../../tests/browser/browser_vimma_urlbar_position.ts),
  [`firefox_owned_windows_ignore_the_position`](../../tests/browser/browser_vimma_urlbar_position.ts),
  [`a_shown_toolbar_ignores_the_position`](../../tests/browser/browser_vimma_urlbar_position.ts)
- Vimma's keys for a permission prompt (`y`, `n`, `Tab`; toolbar shown or hidden) **must
  not** answer it before it has shown for `security.notification_enable_delay` with no key in
  between (any key restarts the wait), **never** from a text field (the page's, the chrome's,
  or the prompt's own, such as the password prompt's username), **never** while one of
  Vimma's own surfaces holds the keyboard (a picker, live grep, the command line, a search being
  typed, the other prompts), **never** in hint, copy or element mode (a label typed from any
  `[modal] hint_chars`, the yank: a page can time a prompt to the mode; `Esc` leaves it, and
  then `y` answers), nor while link labels or a focused block are still on screen after a
  prompt took focus (the next key ends them), so `y` and `n` answer a prompt only in normal and
  resize mode or with focus on the prompt itself, and go through Firefox's own buttons, so
  Firefox's click delay still applies. The wait counts from Firefox's own time for the prompt (`timeShown`), which Firefox moves later on its own (for example when the panel
  moves or resizes, the window is activated or another prompt takes the panel), so an armed key
  never meets a button Firefox's delay still refuses. Vimma **never** gives the prompt focus;
  `Tab` focuses the secondary (Block) button first. A prompt Firefox itself opens with focus on
  its panel (the add-on install prompt, `autofocus` in ExtensionsUI) takes the keys from there,
  under the same delay; no text field has focus then.
  The notice after an add-on install ("<name> was added", Firefox's app menu notification)
  takes `y` (OK) and `p` (its "Pin extension to toolbar" checkbox) under the same rules, and
  `Tab` focuses that checkbox; `n` stays Vimma's, since the notice has no second button.
  Firefox gives that notice no delay of its own, so the wait counts from when Vimma sees it
  shown, filled with another add-on's notice in place, or the window activated, or from the
  last key, and it starts again when the checkbox appears or goes and when a permission prompt
  over it closes. A page cannot raise the notice: it follows only an add-on install or enable
  answered in Firefox's own install prompt or add-ons manager. It grants nothing: `p` moves the
  add-on's button between the toolbar and the extensions menu, and private-window access is
  asked in the install prompt, not here. No other notice of that panel takes the keys (the
  update notices' main button restarts the browser).
  `Esc` presses that notice's OK too, once armed, because Firefox runs no `Esc` of its own for
  the app menu's notices. In normal mode the armed notice takes that `Esc` before the page (a
  page's own `Esc`, a stop, the release of pointer lock come with the next one), as Firefox's
  doorhangers take theirs. An `Esc` while an input method composes is the field's. In a field of a page Vimma reaches, `Esc` leaves the field first and
  the notice stays open. In a tab's page Vimma does not reach (an add-on's own page, such as the
  welcome page a password manager opens on install), which stays in insert mode, `Esc` closes
  the notice and `y` and `p` stay the page's: `Esc` there is taken from the page while the armed
  notice is open, as Firefox's own `Esc` is for its doorhangers, and OK only closes the notice.
  [`Esc closes a notice without an Esc of its own, once armed`](../../packages/vimma-core/test/prompt-keys.test.ts),
  [`esc_closes_the_addon_installed_notice`](../../tests/browser/browser_vimma_toolbar.ts)
  Firefox's passkey and security key (WebAuthn) prompts take the keys under the same rules, but
  their main button is Cancel: `n` presses the button `Esc` runs (Cancel, also in the notices
  whose `Esc` only hides them) and `y` the answer that goes ahead (the passkey, Continue or
  Allow), or nothing where the prompt has none. While the list of other passkeys is open, `y`
  and `n` are the list's, so neither answers from behind the highlighted row; the list's own keys
  (the arrow keys, `Enter`, `Esc` and Firefox's digit access keys for its rows) stay Firefox's.
  [`doorhangerButtons`](../../packages/vimma-core/test/prompt-keys.test.ts),
  [`choosing_a_passkey_from_the_keyboard`](../../tests/browser/browser_vimma_webauthn_prompts.ts),
  [`the_passkey_notices_cancel_with_n`](../../tests/browser/browser_vimma_webauthn_prompts.ts),
  [`doorhangerKey`](../../packages/vimma-core/test/prompt-keys.test.ts),
  [`permission_prompts_answer_y_and_n`](../../tests/browser/browser_vimma_toolbar.ts),
  [`prompt_keys_arm_on_firefoxs_own_delay`](../../tests/browser/browser_vimma_toolbar.ts),
  [`prompt_keys_leave_live_grep_and_find_their_keys`](../../tests/browser/browser_vimma_toolbar.ts),
  [`KEY_KEEPING_MODES`](../../packages/vimma-core/test/modes.test.ts),
  [`prompt_keys_leave_hint_copy_and_element_mode_their_keys`](../../tests/browser/browser_vimma_toolbar.ts),
  [`the_addon_install_prompt_answers_y_and_n`](../../tests/browser/browser_vimma_toolbar.ts),
  [`the_addon_installed_notice_answers_p_and_y`](../../tests/browser/browser_vimma_toolbar.ts),
  [`the_prompts_own_fields_take_their_keys`](../../tests/browser/browser_vimma_password_prompt.ts)
- Firefox's pop-up blocked bar takes the same keys (`y` allows the site, `n` blocks it, `Esc`
  closes the bar; docs/specs/popup-blocked.md) under the same rules. They count only from the
  later of the moment Vimma first sees the bar and the last key pressed in the window, plus
  `security.notification_enable_delay` (0.5 s by default), so any key restarts the wait, and a
  held (repeated) key never answers. They **never** answer from a text field, while a picker,
  the command line or a search holds the keyboard, or in hint, copy or element mode, and
  **never** while a permission prompt or the add-on installed notice is open, whose keys come
  first; Vimma never moves focus onto the bar. In the agent workspace no key answers the bar and `:popups` refuses, and
  `runPopupRow` checks again when a row runs, so neither the keys nor any row (allow, block,
  reset, open, redirect, hide, settings) does anything there (M10). A row runs only on the
  page it was listed for: the picker keeps the page's principal when it opens and refuses a row
  once the tab's principal differs, so a navigation under the open picker cannot land Allow on
  another site. With `dom.disable_open_during_load` locked, `y` and `n` stay the page's and no
  Vimma path writes the site's permission (the keys, the rows and `setSitePopups`, the site
  permissions picker's writer, §19), as Firefox's own menu hides its allow. Allow goes through Firefox's own
  `toggleAllowPopupsForSite` or `SitePermissions`; Block is stored with Firefox's own
  `Services.perms.addFromPrincipal` (SitePermissions removes a block instead of recording it),
  which keeps it for the private session only in a private window (PermissionManager forces
  `EXPIRE_SESSION` for private principals).
  [`popupBarKey`](../../packages/vimma-core/test/prompt-keys.test.ts),
  [`y_answers_only_once_the_bar_is_armed_and_allows_the_site`](../../tests/browser/browser_vimma_popups.ts),
  [`n_blocks_the_site_and_esc_only_closes_the_bar`](../../tests/browser/browser_vimma_popups.ts),
  [`keys_typed_in_a_field_or_the_command_line_are_theirs`](../../tests/browser/browser_vimma_popups.ts),
  [`a_row_never_lands_on_a_site_the_page_navigated_to`](../../tests/browser/browser_vimma_popups.ts),
  [`a_locked_popup_pref_leaves_the_site_permission_alone`](../../tests/browser/browser_vimma_popups.ts),
  [`the_agent_workspace_refuses_and_grants_nothing`](../../tests/browser/browser_vimma_popups.ts)
- Firefox's dialogs over a tab or the window (`commonDialog.xhtml`: leave page, a page's
  `alert`, `confirm` and `prompt`, a sign-in; docs/specs/firefox-dialogs.md) take `y` (the
  main button) and `n` (the button `Esc` runs) under the same wait: from the later of the
  moment the dialog's frame loaded and the last key typed in it, plus
  `security.notification_enable_delay`; a key before then, or held, is swallowed and answers
  nothing. They **never** answer from the dialog's own text fields, and press Firefox's own
  buttons, so a button Firefox keeps disabled stays so. A page can open a dialog under a typing
  hand; the wait is what keeps that typing from answering it.
  [`dialogKey`](../../packages/vimma-core/test/prompt-keys.test.ts),
  [`leave_page_n_stays_y_leaves`](../../tests/browser/browser_vimma_dialog_keys.ts),
  [`prompt_field_types`](../../tests/browser/browser_vimma_dialog_keys.ts)
- The external protocol questions over a tab (`permissionDialog.xhtml`, "Allow this site to
  open the link with ...?", and `appChooser.xhtml`, the application list) take the same keys
  under the same wait: `y` opens another application, so a page that follows a link under a
  typing hand must not get that typing as an answer. The wait for every one of these dialogs
  starts again when `SubDialog` shows the frame (`dialogopen`), so it counts only time on
  screen. `y` **also** waits for Firefox's own guard where Firefox applies it (the permission
  question always; the application list when the permission question was skipped), the main
  button it keeps disabled until the dialog's window has had focus for
  `security.dialog_enable_delay` (`EnableDelayHelper`): it is swallowed, never queued, while the
  button is disabled. Only `SubDialog` frames (`.dialogFrame`) are taken. `n` (Cancel) opens nothing. A checkbox ("Always allow") is not a text
  field, so the keys answer from it, and the box's state is the user's, never changed by them.
  [`protocol_permission_n_cancels_y_opens`](../../tests/browser/browser_vimma_dialog_keys.ts),
  [`protocol_app_chooser`](../../tests/browser/browser_vimma_dialog_keys.ts)
- The download question (`unknownContentType.xhtml`, a window of its own opened over the
  browser window) takes the same keys under the same wait, from the window's `load` and again
  each time it becomes the active window: `y`
  presses OK, which saves the file or opens it with an application, so it **also** waits for
  the OK button Firefox keeps disabled (`EnableDelayHelper`), and `n` cancels the download.
  Only a window whose opener is the browser window and whose document is the download question
  is taken; its keys are read in that window, never from a page.
  [`download_n_cancels_y_saves`](../../tests/browser/browser_vimma_dialog_keys.ts)
- Accepted, low: a page can time a reveal under the pointer (a permission request shows the
  prompt bar, a download the full toolbar); there is no hover reveal. See the spec's Security
  section.
- C4. Vimma's start page stands in for Firefox's `about:home`, `about:newtab` and `about:welcome`
  modules in the parent process (`start/StartPage.sys.mts`): while `vimma.startpage.newtab` is
  on, these loads are the chrome start page in the parent, and the stand-in's flags have no
  `URI_SAFE_FOR_UNTRUSTED_CONTENT`, child-process or `MAKE_LINKABLE` flag, so the web can neither
  load nor link to it. Turned off, it hands loads to Firefox's module and its flags. Once it has
  handed out Firefox's page, it **keeps** Firefox's module and flags, whatever the pref, until
  the last privilegedabout process it saw start (`ipc:content-created`) ends
  (`ipc:content-shutdown`): the parent checks every principal that process sends against the
  about: module's flags of that moment and kills the process on a mismatch (#950). Nothing else
  clears that: not the end of another content process, and not "no privilegedabout process is
  alive", since a process still launching is not listed yet. Nor does the end of the last one
  while one of Firefox's channels it handed out is still loading (#984): the parent opens a
  document channel as it creates it, keeps it suspended while it picks and launches the page's
  process, and lets it finish only after that process is alive (`ipc:content-created` comes
  first), so a page still on its way to a process holds the latch until a privilegedabout
  process ends after it arrives. Finished channels hold nothing, so the start page still comes
  back. Page loads that web content starts cannot reach these modules (no `MAKE_LINKABLE`), and
  a channel only ever keeps the latch, never clears it. The stand-in only ever falls back to
  Firefox's own module, never the other way round while Firefox's page may live. **⚠ limit:**
  this rests on the channel staying pending until its process is noted, which is how
  `DocumentLoadListener` and `ContentParent` work today (not tested with a real launch racing a
  process's end; the test stands in a suspended channel). If that changed, both orderings it
  covers would come back: a page in a new process without the latch, killed the next time the
  pref is turned on, and a load picked after the last process ended reading the start page's
  flags, which puts Firefox's page in the parent, where it does not work and the web cannot
  reach it. Firefox keeps one privilegedabout process alive, so either needs that process to
  crash or the keep-alive pref set to 0.
  [`typed_firefox_pages_open_the_start_page`](../../tests/browser/browser_vimma_firefox_surfaces_trim.ts),
  [`firefox_flags_stay_until_a_privilegedabout_process_ends`](../../tests/browser/browser_vimma_firefox_page_process.ts),
  [`firefox_flags_stay_while_its_page_is_on_its_way`](../../tests/browser/browser_vimma_firefox_page_process.ts),
  [`turning_the_start_page_on_keeps_firefox_new_tab_alive`](../../tests/browser/browser_vimma_firefox_page_process.ts)
- C5. A press on the tab line ([tab-line-mouse](../specs/tab-line-mouse.md)) **must** act only
  while `[ui] tabline_mouse` is on, and only for a mouse event on the chrome element itself:
  its `mousedown` listener is added without `wantsUntrusted`, and no code of Vimma's dispatches
  a mouse event at the line or forwards one to it from a page, an actor or the control socket,
  so neither a page nor an agent can press it (an `isTrusted` check would not tell them apart,
  since chrome-made events are trusted; the guard is that no such path exists). The tab a press
  means **must** come from the id the chrome code attached to the entry's element when it drew
  it, never from the entry's text. A double press **must** close only the tab whose entry is
  under both presses, and only when that tab is the current tab at the second press, so that a
  page that moves the entries by changing its title between the presses closes nothing; a third
  press does nothing, and after a close the line ignores presses until the pointer moves. No
  press acts while the selected tab shows a tab-modal question ("leave this page?") or while the
  line's own close runs, since a second close would skip the question. **⚠ limit:** a page can still move the entries just before a first press
  (a title sets its entry's width), so that press switches to a neighbour of the tab meant; the
  reader sees it become current before a second press closes it, and a closed tab reopens with
  `ctrl+shift+t`.
  [`a_press_a_page_dispatches_changes_nothing`](../../tests/browser/browser_vimma_tabline_mouse.ts),
  [`a_second_press_on_another_tab_closes_nothing`](../../tests/browser/browser_vimma_tabline_mouse.ts),
  [`a_triple_press_closes_one_tab`](../../tests/browser/browser_vimma_tabline_mouse.ts),
  [`a_fourth_press_waits_for_the_pointer_to_move`](../../tests/browser/browser_vimma_tabline_mouse.ts),
  [`a_beforeunload_question_keeps_the_tab_when_refused`](../../tests/browser/browser_vimma_tabline_mouse.ts),
  [`off_by_default_a_press_does_nothing`](../../tests/browser/browser_vimma_tabline_mouse.ts),
  [`a second press on another tab does nothing`](../../packages/vimma-core/test/tabline.test.ts)
- C6. The tutorial, `about:vimma-tutor` ([tutor](../specs/tutor.md), decisions 9, 17 and 18),
  is a privileged page that **only observes**. It is registered as about:vimma-whatsnew is, in
  every profile with no pref to turn it off (Delivery 6 removed `vimma.feature.tutor`, so the
  page is reachable from `:tutor` and from about:vimma's link for every user): a `chrome://`
  document in the parent process with `ALLOW_SCRIPT | IS_SECURE_CHROME_UI` and **neither** `URI_SAFE_FOR_UNTRUSTED_CONTENT` nor
  `MAKE_LINKABLE`, under the start page's content security policy, so no web page can load, link
  to or frame it. An agent cannot open it (`agent-open` loads only http and https), and `:tutor`
  run in the agent workspace opens it in the workspace shown before, never in the agent
  workspace. The page's script and its host module (`tutor/`) **must not** import a host
  operation or run an action, **must not** add a key listener, and write no pref but the two
  progress prefs, `vimma.tutor.done` and `vimma.tutor.opened`, and those never from a private
  window. They read the keymap in force, the page's own scroll position, address fragment,
  selection and practice fields, and the lesson `:tutor` asks for, which the host hands over
  through an observer topic to a page already drawn, and otherwise leaves in core's tutor module
  (`askLesson`) for the page to take when it attaches, never through an import of the host: the
  page's module loads with the page ([startup-lazy-modules](../specs/startup-lazy-modules.md),
  decision 3). Of the host they read only the tab's mode, through
  `VimmaHost.socketStatus` (the read the control socket's `state` makes, which changes nothing,
  S9) and its change callback, and whether the key list is open and its filter holds more than
  spaces, through `VimmaHost.keyList`: two flags, **never** the filter's text, so nothing the
  reader types in the window's own surfaces reaches the page (decision 24); the split the
  tutorial is shown in, through `VimmaHost.splitOf`: its tabs as their browsers' ids, the name of
  its last preset, whether a pane is zoomed and the direction of the focus key back to the
  tutorial; and the window's workspaces, through `VimmaHost.workspaceList`: their ids, the
  shown one's id and name, the agent workspace's id and whether the workspace picker is open;
  and whether the side panel and whether the bookmarks panel is open, through
  `VimmaHost.panels`: two flags, **never** their rows, so no tab title, address or bookmark
  reaches the page (decision 28).
  A workspace counts as made in the lesson only when it is shown straight from the tutorial and
  its id was neither there when the lesson began nor made while another tab was selected, so a
  workspace the reader had, renamed or not, is never named for deletion (decision 12); the name
  is set as text and `state.tutor` never carries it. Of the window they
  read only whether its address bar or the tutorial's page has the focus
  (`document.activeElement`, `gURLBar.focused`, `gBrowser.selectedBrowser`), and, while the
  tutorial's tab is shown, the tab line's tabs as their browsers' ids and the selected one
  (`gBrowser.getTabForBrowser`, `gBrowser.visibleTabs`): no address, title or page content.
  They listen through `focus` listeners on the window and on the page, and through the tab
  line's `TabOpen`, `TabClose`, `TabSelect`, `TabMove`, `TabShow` and `TabHide`, which carry no
  page content; a page removes the window's when it unloads, and moves them to the window its tab
  is moved to at the next focus, state or tab-line event there. The page listens for `scroll`,
  `popstate`, `input` (the practice fields' text, read for their checks and never stored or
  sent) and `selectionchange`, of which it keeps only which occurrence of lesson 9's practice
  word the selection is exactly on (decision 27). It **neither reads nor writes the clipboard**:
  lesson 10 ticks on what the reader pastes into its own field (behaviour 27); it marks its own
  history entries with
  `history.replaceState` to tell going back from following a link. Every part of a lesson's text
  is set as text, split by core's `textParts`. `state.tutor` carries lesson numbers and step ids
  from the lesson table only (S9). Lessons 12 to 14 are read and add no read of their own: they
  describe `config.toml` and `:theme`, and the page writes no `config.toml` and sets no theme
  (decision 29). Its one address out of the browser is the guide on GitHub, linked from the
  line after lesson 8 and from lesson 14: an ordinary navigation the reader makes, and nothing is
  requested before it (behaviour 17). The setup's welcome and last screens and the start page
  name the page without opening it; about:vimma links to it, which only a privileged page can
  do; the start page reads `vimma.tutor.opened` to hide its item and writes nothing.
  [`the tutorial imports no host operation, listens for no key, writes only its progress`](../../tools/security/test/chrome-source.test.ts),
  [`web_content_and_agents_cannot_open_the_page`](../../tests/browser/browser_vimma_tutor.ts),
  [`the_address_a_paragraph_and_a_word_pasted_tick_lesson_ten`](../../tests/browser/browser_vimma_tutor_find_copy.ts),
  [`the_side_panel_and_the_bookmarks_panel_tick_lesson_eleven`](../../tests/browser/browser_vimma_tutor_panels.ts),
  [`the_reading_lessons_are_read_and_never_ticked`](../../tests/browser/browser_vimma_tutor_reading.ts),
  [`a_bound_command_shows_as_its_key_and_the_file_is_untouched`](../../tests/browser/browser_vimma_tutor_reading.ts),
  [`the_page_listens_for_no_key_and_runs_no_host_command`](../../tests/browser/browser_vimma_tutor.ts),
  [`from_the_agent_workspace_the_page_opens_where_the_user_came_from`](../../tests/browser/browser_vimma_tutor.ts),
  [`a_private_window_reads_and_writes_no_progress`](../../tests/browser/browser_vimma_tutor.ts),
  [`the_tutorial_is_there_with_no_pref`](../../tests/browser/browser_vimma_tutor.ts),
  [`the_address_bar_and_back_and_tutor_five_tick_lesson_four`](../../tests/browser/browser_vimma_tutor_lessons.ts),
  [`the_checks_follow_the_tab_to_another_window`](../../tests/browser/browser_vimma_tutor_lessons.ts),
  [`the_key_list_opened_filtered_and_closed_ticks_lesson_five`](../../tests/browser/browser_vimma_tutor_window.ts),
  [`a_tab_of_another_workspace_or_window_ticks_nothing`](../../tests/browser/browser_vimma_tutor_window.ts),
  [`a_pane_showing_the_readers_tab_is_closed_with_ctrl_b_x`](../../tests/browser/browser_vimma_tutor_panes.ts),
  [`the_page_names_the_workspace_made_whatever_its_name_and_no_other`](../../tests/browser/browser_vimma_tutor_workspaces.ts),
  [`tutor_opens_lesson_one_and_selects_the_open_page`](../../tests/browser/browser_vimma_tutor.ts),
  [`it_links_to_the_tutorial_beside_the_setup`](../../tests/browser/browser_vimma_about.ts),
  [`the_tutor_item_shows_until_the_tutorial_was_opened`](../../tests/browser/browser_vimma_start_page.ts)
