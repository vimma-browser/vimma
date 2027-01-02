## 9. Privacy defaults

Spec: [m0-mozilla-services](../specs/m0-mozilla-services.md),
[m0-safebrowsing-key](../specs/m0-safebrowsing-key.md),
[password-storage](../specs/password-storage.md), [agent-apis](../specs/agent-apis.md),
[recorded-apis](../specs/recorded-apis.md), [keyboard-logins](../specs/keyboard-logins.md).

- P1. Vimma **must** be built without telemetry reporting and upload nothing.
  [`test_no_telemetry_upload`](../../tests/browser/browser_vimma_mozilla_services.ts)
- P2. Studies and experiments (Normandy, Nimbus) **never** run.
  [`test_normandy_and_nimbus_do_not_run`](../../tests/browser/browser_vimma_mozilla_services.ts),
  [`test_studies_crash_and_sponsored_defaults_are_off`](../../tests/browser/browser_vimma_mozilla_services.ts)
- P3. Sponsored content and suggestions are **never** shown by default.
  [`test_no_sponsored_address_bar_suggestions`](../../tests/browser/browser_vimma_mozilla_services.ts),
  [`test_sponsored_suggestions_survive_suggest_migrations`](../../tests/browser/browser_vimma_mozilla_services.ts)
- P4. Crash reports are **never** sent. [`test_no_crash_reporter`](../../tests/browser/browser_vimma_crash_reporter.ts)
- P5. Security services (add-on blocklist, CRLite, add-on updates) **must** keep Firefox's
  defaults. [`test_security_services_stay_on`](../../tests/browser/browser_vimma_mozilla_services.ts)
- P6. Safe Browsing **must** be on in a build with a Google key, and honestly off (Settings
  says so) in one without.
  [`test_keyed_build_fetches_google_lists`](../../tests/browser/browser_vimma_safebrowsing.ts),
  [`test_keyless_build_is_honestly_off`](../../tests/browser/browser_vimma_safebrowsing.ts)
- P7. Site permissions (camera, location, notifications …) **must** be kept per container, so
  per workspace (`permissions.isolateBy.userContext`;
  [vimma-mcp](../specs/vimma-mcp.md) decision 30): one given in one workspace never applies to the
  same site in another, the agent workspace included.
  [`test_site_permissions_are_per_workspace`](../../tests/browser/browser_vimma_mcp_agent_pages.ts)
- P8. A shipped build **must** have release Firefox's developer-tools defaults, although
  `MOZILLA_OFFICIAL` is unset (it would turn telemetry upload on, P1): no chrome-privileged
  Browser Console or Browser Toolbox (`devtools.chrome.enabled`), no remote debugging
  (`devtools.debugger.remote-enabled`, so `--start-debugger-server` is ignored), no `dump()` or
  chrome console output on stdout (`browser.dom.window.dump.enabled`,
  `devtools.console.stdout.chrome`), and the web console's paste guard on
  (`devtools.selfxss.count` = 0). The branding prefs set them. Only the dev harnesses' own
  profiles turn devtools back on: `npm start`'s `user.js` the first four, the site suite's
  (`tools/sites`) chrome and remote debugging. A console opened while `devtools.chrome.enabled`
  is true writes `devtools.selfxss.count` = 5 as a user value (upstream), so the guide says to
  reset it after turning the tools off.
  [`test_devtools_defaults_match_official_firefox`](../../tests/browser/browser_vimma_mozilla_services.ts),
  [`startPrefs`](../../tools/test/start.test.ts)
- P9. Vimma opens Firefox's import wizard only from the setup page, as a dialog over the setup
  page's own tab, and **never** where the `DisableProfileImport` policy forbids it (spec
  [setup-v2](../specs/setup-v2.md), behaviour 23). Vimma passes the wizard only its entry point;
  the wizard reads other browsers' profiles on this computer and sends nothing anywhere.
  [`import_wizard_opens_over_the_setup_tab_and_resolves_when_it_closes`](../../tests/browser/browser_vimma_setup_moving_in.ts),
  [`import_wizard_opens_only_over_the_setup_page`](../../tests/browser/browser_vimma_setup_moving_in.ts),
  [`import_wizard_respects_the_policy`](../../tests/browser/browser_vimma_setup_moving_in.ts),
  [`closing_the_setup_tab_resolves_the_wizard_and_a_new_one_opens`](../../tests/browser/browser_vimma_setup_moving_in.ts),
  [`asks for Make default and the import wizard only from the setup host`](../../tools/security/test/chrome-source.test.ts)
- P10. Saved passwords **must** keep Firefox's defaults (`signon.rememberSignons` and
  `signon.autofillForms` both `true`) unless `config.toml`'s `[passwords] save` or
  `fill_on_load` says otherwise. Vimma sets them on the default branch only, at each read of
  `config.toml`, so it writes no user value for them, removing a key brings back Firefox's
  default, and a value the user set in Settings or `about:config` wins (as does one Firefox Sync
  brings, a policy's, or an add-on's that differs). The values applied are remembered in
  `vimma.passwords.lastSave` and `vimma.passwords.lastFillOnLoad` and set again as the
  first window opens, before it loads a page, since the default branch is not saved
  and `config.toml` is read asynchronously; a file with errors, or one that cannot be read, that
  leaves only the built-in defaults to stand in keeps those values instead of turning saving and
  fill on load back on. No page can set them: `config.toml` is the user's file (section 8).
  Turning `save` off deletes no stored login.
  Accepted risk: with the default `fill_on_load = true`, a script on the page can read a login
  filled as the page loads (spec decision 8); the guide says so with the key that stops it.
  [`save_false_sets_remember_signons_on_the_default_branch`](../../tests/browser/browser_vimma_passwords.ts),
  [`fill_on_load_false_leaves_a_saved_login_unfilled_until_it_is_picked`](../../tests/browser/browser_vimma_passwords.ts),
  [`fill_on_load_true_fills_a_saved_login_as_the_page_loads`](../../tests/browser/browser_vimma_passwords.ts),
  [`a_value_set_in_settings_wins_over_config_toml`](../../tests/browser/browser_vimma_passwords.ts),
  [`removing_the_key_restores_firefoxs_default`](../../tests/browser/browser_vimma_passwords.ts),
  [`a_config_change_applies_without_a_restart`](../../tests/browser/browser_vimma_passwords.ts),
  [`save_false_neither_fills_nor_lists_a_saved_login`](../../tests/browser/browser_vimma_passwords.ts),
  [`the_values_in_force_are_remembered_for_the_next_start`](../../tests/browser/browser_vimma_passwords.ts),
  [`configure_null_keeps_the_values_in_force`](../../tests/browser/browser_vimma_passwords.ts),
  [`save and fill_on_load default to true`](../../packages/vimma-core/test/config-passwords.test.ts)
- P11. Vimma opens Firefox's primary password dialog (`changemp.xhtml`) only from the setup
  host, after `enter` on the saved passwords step's offer, as a dialog over the setup page's own
  tab; **never** in a private window, over another page, when a primary password is already
  set, or when policy forbids creating one (`createMasterPassword`: `DisableMasterPasswordCreation`
  or `PrimaryPassword: false`), and where Settings asks for the system's login before a first
  primary password (`LoginHelper.getOSAuthEnabled()`, Windows and macOS) it asks first too
  (spec [password-storage](../specs/password-storage.md), behaviour 5 and decision 6). The
  password is typed into Firefox's dialog only; Vimma reads back whether one is set, nothing
  else. The setup page takes the focus back only after the dialog's own "changed" alert is
  answered.
  [`keeping_saved_passwords_offers_the_primary_password_dialog_when_none_is_set`](../../tests/browser/browser_vimma_setup_v2_essentials.ts),
  [`setting_a_primary_password_waits_for_its_alert_then_moves_on`](../../tests/browser/browser_vimma_setup_v2_essentials.ts),
  [`the_primary_password_offer_is_absent_when_one_is_set`](../../tests/browser/browser_vimma_setup_v2_essentials.ts),
  [`primary_password_dialog_opens_only_over_the_setup_page`](../../tests/browser/browser_vimma_setup_v2_essentials.ts),
  [`primary_password_offer_respects_the_policy`](../../tests/browser/browser_vimma_setup_v2_essentials.ts),
  [`opens the primary password dialog only from the setup host`](../../tools/security/test/chrome-source.test.ts)
- P12. A service's OpenAPI description, named by its file in `apis/`, is downloaded only when its service is
  first used, again with its `ETag` at most once a day while it is used (after a failed
  revalidation of a cached index, at most every 5 minutes until one succeeds, kept by the one
  `IndexMemory` of `packages/vimma-core/src/api/index-memory.ts` that `ApiHost` holds:
  [`a failure holds the download back with its reason until exactly RETRY_MS after it`](../../packages/vimma-core/test/index-memory.test.ts)),
  and on
  `:api refresh <name>`, or for each kept service in turn on `:api refresh` with no name;
  **never** when the file is read. While `apis/` holds no service and `[mcp] api_propose` is
  `"off"`, no description is downloaded except one the user asks for with `:api add <address>`
  ([agent-apis](../specs/agent-apis.md), decisions 9 and 18, with 18's since-changed note).
  The download goes to the `spec` address alone, made as an agent's API request is
  (12-agents-mcp.md M69): without cookies or the HTTP cache, following no redirect, stopped at
  60 s, never carrying a service's token (M71), refused before any request when the address is
  a local address or name (decision 4), and
  refused at connect time, before the request is written, when a public name resolves to a
  local address (M69 lists what this does not cover: a proxy, a locked captive portal, and the
  local ranges Firefox counts as public, for which only the TLS hello is sent). An agent's
  `vimma_api_call` downloads a description not yet cached before its question, since the
  request it asks about is built from the index. An agent's proposal of a service downloads
  its description once, before the question (for an agent without a grant, after a question of
  its own; 12-agents-mcp.md M73), from the
  `spec` the question showed, to check that it names `base`'s origin; a refused proposal keeps
  nothing of it, and a tried one keeps its index in memory only, with the try in `ApiHost`'s one `ApiTries`
  (`packages/vimma-core/src/api/api-tries.ts`), never in the profile. The
  user's `:api add <address>` downloads the description at that address before its question,
  since the question shows the `base` taken from it. It tells the description's host only that this browser asked for it. At most
  32 MiB of the unpacked body is read, counted as each piece arrives, so a compression bomb is
  stopped there rather than buffered. The download and a file's
  read happen in the parent; the worker that converts the description is handed its bytes and
  makes no request and reads no file, so no message to it can reach the network or the disk. What is kept afterwards
  is the compiled operation index, in `<profile>/vimma/api-index/` (mode 0600), which holds the
  `spec` address or path and nothing else of the user's. A download that fails, or a
  downloaded description that no longer converts, leaves the last good index in force and in the
  cache (behaviour 65), while a description file that no longer converts leaves none, and the time and reason of the failure are held in memory only; an index whose service leaves
  `apis/` (removed by hand or with `:api remove`) is deleted at the next read. The indexes earlier builds kept in `<profile>/vimma/apis/`
  (only the files named by a hash) are deleted at the first read. Beside the stored tokens,
  `<profile>/vimma/api-tokens.json` (mode 0600) keeps for each token entered the origin it is
  bound to, the date it was entered, the expiry date the user typed and the expiry notice last
  said, never any part of the token (12-agents-mcp.md M71); an entry goes when its token is
  forgotten. A service whose file sets `token_query` (behaviour 53) gets its key in each
  request's address, which the service and any proxy on the way see and may log, as they would
  for any client of that service; Vimma shows and keeps that address with `[token]` in its
  place (12-agents-mcp.md M71), and the guide advises a header where the service takes one.
  `<profile>/vimma/api-operations-seen.json` (mode 0600) keeps, for each service with `only`,
  the ids of the operations approved and of those in force at the last index, and a SHA-256
  digest of its `spec`, `only` and `base`, never an address ([agent-apis](../specs/agent-apis.md)
  behaviour 56); a service's entry goes when its file leaves `apis/`.
  Not yet covered: a `spec` file path must name a local regular file, since a read that blocks
  (a FIFO swapped in, a hung network mount) holds IOUtils' queue past the 60 s limit.
  [`without_service_files_nothing_is_in_force_or_downloaded`](../../tests/browser/browser_vimma_agent_apis.ts),
  [`service_files_are_read_and_an_error_puts_only_its_own_out_of_force`](../../tests/browser/browser_vimma_agent_apis.ts),
  [`refresh_downloads_converts_and_caches_the_index`](../../tests/browser/browser_vimma_agent_apis.ts),
  [`a_redirect_is_not_followed`](../../tests/browser/browser_vimma_agent_apis.ts),
  [`a_description_over_the_byte_limit_is_stopped`](../../tests/browser/browser_vimma_agent_apis.ts),
  [`a_local_spec_address_is_refused_before_any_request`](../../tests/browser/browser_vimma_agent_apis.ts),
  [`a_compressed_description_is_counted_unpacked`](../../tests/browser/browser_vimma_agent_apis.ts),
  [`a_description_on_a_name_of_a_local_address_is_not_downloaded`](../../tests/browser/browser_vimma_agent_apis_local.ts),
  [`the_index_worker_converts_bytes_and_makes_no_request`](../../tests/browser/browser_vimma_agent_apis.ts),
  [`a_failed_refresh_keeps_the_index_and_marks_the_row`](../../tests/browser/browser_vimma_agent_apis_refresh.ts),
  [`api_refresh_without_a_name_refreshes_all_and_each_ends_in_a_notice`](../../tests/browser/browser_vimma_agent_apis_refresh.ts),
  [`a_broken_description_file_keeps_no_index_and_says_so`](../../tests/browser/browser_vimma_agent_apis_refresh.ts),
  [`a_removed_service_leaves_no_cached_index`](../../tests/browser/browser_vimma_agent_apis.ts)
- P13. A recording ([recorded-apis](../specs/recorded-apis.md) behaviours 7 to 14, 33 and 50;
  23-recorded-apis.md) reads the requests and replies, bodies included, that pages of the agent
  containers (the agent workspace's own and each conversation's own, whoever started it) make
  with `fetch` or `XMLHttpRequest` from a top-level page on the recorded site to its own hosts
  with a JSON reply (RA4), and nothing else, and **never** anything outside a recording that
  your `y` started, whose mark the status bar shows for as long as it observes (RA1, RA2). The
  raw traffic is held in the parent process's memory and dropped at the stop (RA6). The seen
  list, shapes only (RA5), is held in memory until Vimma quits, `:api remove` or a new
  recording of that name. (Since changed: a seen list not kept yet also waits in the profile
  for 7 days, mode 0600, with the values RA15 kept, and comes back after a restart; Firefox's
  history clearing does not remove it, `:api remove` does; RA24.) Of what a recording sees, only a keep, or a `y` to a new recording's diff (RA13), writes to disk: the two files of F11 in `apis/`, which
  hold shapes, the approved ids, the purpose and the date of the recording. Besides those, the daily caps (RA10) keep the times of a recorded service's calls across restarts, never a value.
  What a recording reads and holds:
  [`what_a_recording_does_not_observe`](../../tests/browser/browser_vimma_api_record_scope.ts),
  [`no_value_of_the_traffic_is_kept`](../../tests/browser/browser_vimma_api_record_memory.ts).
  What a seen list, a keep and the daily caps write:
  [`a_seen_list_reaches_no_file_but_its_waiting_file`](../../tests/browser/browser_vimma_api_record_seen.ts),
  [`k_keeps_both_files_and_turns_the_listed_writes_on`](../../tests/browser/browser_vimma_api_record_propose.ts),
  [`the description reads back and holds no value`](../../packages/vimma-core/test/recorded-derive.test.ts),
  [`text keeps times only, pruned to 24 hours, services in name order, and reads back`](../../packages/vimma-core/test/recorded-caps.test.ts),
  [`over_the_days_cap_a_read_is_busy_before_anything_is_sent`](../../tests/browser/browser_vimma_api_record_call.ts).
  A recording is also to keep a few values of the traffic (RA15): two media types with their
  operation, the `Accept` a page's script set and a JSON body's `Content-Type`, which are
  written in the description as part of the shape; and header and parameter values that the
  site sends every time and that pass every test of RA15's filter. Those values are held in
  memory with the seen list, shown in the question of a keep, written by the keep to the
  service's own file (F11) and **never** to the description or the profile, sent **only**
  to the recorded site's own hosts, and **never** sent to a model by Vimma (RA16). A
  recording counts the script requests to the site's own hosts whose reply is a page, and
  those that go to another company's host with a JSON reply, of which it reads only the host
  name and the reply's media type; it keeps the counts and at most three host names with the
  seen list and in the description, which a keep writes (RA20):
  [`a_stop_says_what_the_recording_did_not_cover`](../../tests/browser/browser_vimma_api_record_uncovered.ts).
  Built: the kept `Accept` (in the description), and the values held with the seen list,
  shown in the question of a keep and written by it to the service's own file, never to the
  description or the profile:
  [`a_constant_is_kept_with_the_seen_list_and_a_set_cookie_value_is_not`](../../tests/browser/browser_vimma_api_record_keep.ts),
  [`k_writes_the_values_the_question_showed_and_the_description_none`](../../tests/browser/browser_vimma_api_record_keep.ts).
  A call sends a kept header and default to the site and never tells them to the agent:
  [`a_kept_header_and_default_are_sent_and_never_told_to_the_agent`](../../tests/browser/browser_vimma_api_record_send.ts).
- P14. Vimma **never** holds a saved login. For Firefox's saved logins the login key
  (`login.fill`, spec [keyboard-logins](../specs/keyboard-logins.md), behaviour 3 and decisions 3,
  4 and 16) asks the page's frames which field Firefox's login manager treats as a login field,
  focuses it as `gi` does and opens Firefox's own list (the form fill controller's
  `showPopup()`): the list, the fill, the primary password prompt and the "connection is not
  secure" row stay Firefox's, and nothing is written into the page before the user's `Enter`.
  Vimma selects the list's first login, and **none** when the list starts with Firefox's
  "connection is not secure" row, so that `Enter` alone fills nothing there; never an action
  row (the footer that opens the password manager, a generated password). A
  frame's answer is only the field's kind and whether it has focus (`parseLoginFieldReply`;
  anything else is dropped). The one fact about saved logins the parent reads is how many Firefox
  holds for the field's origin and the other origins of its site that Firefox's list offers
  and that can be named without listing the store (its `http:` twin, its parent hosts, `www.` of
  its base domain), counted with `countLoginsAsync`, which decrypts nothing and asks for no
  primary password. The origin is read in the parent from the frame's principal, never from
  the page's answer. For a manager add-on Vimma runs its command or opens its popup (A4 to A6)
  and reads nothing of its vault. No user name, origin of a login, field value or command
  argument is written to a log, the browser console or `about:vimma`. Accepted risk: a filled
  password is a field value the page's scripts can read, after this key as after a click, and
  with `fill_on_load = false` the key keeps that setting's promise (P10). Accepted risk: when
  the user presses the key, the page can tell from whether its field takes focus whether logins
  are saved for its site, as it can from Firefox filling a form on load. Accepted risk: the key
  gives each frame 2 s to answer (`LOGIN_FRAME_WAIT_MS`, so that a frame of another site on a
  busy machine is not missed), and a key or click meanwhile does not cancel it, so a slow frame's
  field can take focus after the user has moved on within the tab; it does not once the tab is
  no longer the selected one or that frame shows another document.
  [`the_key_focuses_the_username_field_and_opens_the_list`](../../tests/browser/browser_vimma_login_fill.ts),
  [`nothing_is_filled_before_enter`](../../tests/browser/browser_vimma_login_fill.ts),
  [`enter_fills_the_selected_login`](../../tests/browser/browser_vimma_login_fill.ts),
  [`an_insecure_page_selects_no_row`](../../tests/browser/browser_vimma_login_fill.ts),
  [`a_list_without_a_login_selects_no_row`](../../tests/browser/browser_vimma_login_fill.ts),
  [`the_field_in_a_cross_origin_frame_is_found`](../../tests/browser/browser_vimma_login_fill.ts),
  [`no_saved_login_says_so`](../../tests/browser/browser_vimma_login_fill.ts),
  [`counting_the_logins_asks_for_no_primary_password`](../../tests/browser/browser_vimma_login_fill.ts),
  [`auto_runs_the_one_known_managers_fill_command`](../../tests/browser/browser_vimma_login_fill_addons.ts),
  [`parseLoginFieldReply`](../../packages/vimma-core/test/logins.test.ts),
  [`reads saved logins only for its own keys, never a site's`](../../tools/security/test/chrome-source.test.ts).
- P15. Agent site notes ([agent-site-notes](../specs/agent-site-notes.md) behaviours 9 to 11;
  12-agents-mcp.md M123 to M127) **must** stay in `<profile>/vimma-site-notes.json`, mode 0600,
  never synced and never sent anywhere but to an agent with a result about a page of the note's
  own site. The file names sites, the kinds of line and times, and a site's search address with
  its parameter's name, never a page's words, a search's words or a task. `:mcp notes` lists and
  removes them; `:mcp forget`, `:mcp notes clear` and clearing all history remove every note,
  and clearing a site's history that site's.
  [`mcp_notes_clear_and_mcp_forget_remove_every_note`](../../tests/browser/browser_vimma_agent_site_notes.ts),
  [`clearing_history_for_a_site_removes_its_notes`](../../tests/browser/browser_vimma_agent_site_notes.ts)
