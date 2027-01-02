## 8. `config.toml` (`config/ConfigHost.sys.mts`)

A local file you trust and edit, with the files its `import` line names (F16). Spec:
[m5-config-load](../specs/m5-config-load.md), [config-imports](../specs/config-imports.md),
[ADR-008](../adr/008-config-toml.md).

- F1. A config.toml Vimma creates **must** be mode 0600 in a 0700 folder; Vimma never creates
  routes.toml (F9), and never creates or writes a file config.toml imports (F16). Vimma changes an existing file only from `:route add` (an append to the
  routes file: routes.toml when it exists, else config.toml), the setup page's setting steps
  (each step's own keys on its `enter`, never from a private window; the saved passwords step's
  only key is `[passwords] save`, and its primary password offer writes nothing: the password
  is typed into Firefox's own dialog, `changemp.xhtml`, which the page never reads), the built-in agent's
  setup, `:siteunbind --save` / `:sitebind --delete`, the bookmarks write-back into
  config.toml's inline `[bookmarks.<name>]` tables (F7), the user's yes to an agent's proposal
  of a service, which creates one new file `apis/<name>.toml` (F10; the one entry of this list
  whose values come from an agent), the user's `:api keep` of a tried service and `k` on
  `:api add`'s question, which create one such file the same way (F10), and the user's
  `:api remove` (or `d` in `:api list`) and
  `:api restore`, which move one service's files aside and back within `apis/` (F10), and the
  user's `:api rename`, which moves one service's file to a new name within `apis/` (F10), and the
  user's `:api confirm`, `:api set` and `:api token` on a service without
  `auth = "token"` (or `c`, `w` and `t` on its row of `:api` or in its view, which run those
  commands), which each rewrite one line of a service's file in place, and the user's
  `:api keep` of a widening (or `k` on a kept recorded service's widening), which rewrites its
  `only` and `purpose` lines (F10), each run
  one at a time in the one queue of config.toml, routes.toml, bookmarks.toml and `apis/` edits,
  so that no two edits race. A
  table the line edit cannot change safely (an inline `table = { … }`) is refused with the line
  to set by hand; one written as dotted `table.key = …` lines is edited on those lines. Every edit goes through
  `ConfigHost`'s atomic writer (`writeFileNow`; `rewriteConfig`; the setup's keys through
  `setConfigKeys` and `setTomlKeys`), never on a parse error, when the file would not load with
  the edit (checked with `parseConfig` or `parseRoutesFile` before the rename) or when it
  changed while it was edited, atomically through a renamed temporary file that has the file's
  mode before any text goes in, renamed over the target of a symlinked file. A setup step names only a step and the index of a choice the host sent that
  page; the host plans the keys from its own step table against the file as it is at `enter`,
  and writes only those that change the value in force, so an edit made meanwhile is kept. The
  one value a page proposes is the prefix step's own key: the host reads it as one chord in
  Vimma's key notation, judges it again by the keymap of the file at `enter` (a key with ctrl,
  alt or meta, not esc, enter or tab, not the leader, not a key `[firefox] enable` gives back,
  not copy, paste, cut, undo, redo or macOS's quit, hide, minimize and settings, not a
  text-field key while insert editing is on, not the first key of a binding outside the prefix),
  and writes only `[keys] prefix` with that
  chord's canonical text, so the page can neither name another key nor put text of its own in
  the file. The keys pressed while the step waits for one stay in the page's memory: Vimma does
  not keep them among its recent keys, and only the chord saved reaches the host.
  [`a_missing_folder_is_created_private`](../../tests/browser/browser_vimma_config_first_run.ts),
  [`an_existing_file_is_never_touched`](../../tests/browser/browser_vimma_config_first_run.ts),
  [`route_add_creates_a_private_config_toml`](../../tests/browser/browser_vimma_security_invariants.ts),
  [`route_add_writes_nothing_over_a_file_changed_meanwhile`](../../tests/browser/browser_vimma_routes_file.ts),
  [`a_step_creates_a_private_config_toml_when_absent`](../../tests/browser/browser_vimma_setup.ts),
  [`a_step_keeps_comments_and_mode_of_config_toml`](../../tests/browser/browser_vimma_setup.ts),
  [`a_parse_error_writes_nothing_and_action_steps_still_work`](../../tests/browser/browser_vimma_setup_v2_flow.ts),
  [`an_edit_made_while_a_step_is_open_is_kept`](../../tests/browser/browser_vimma_setup_v2_flow.ts),
  [`a_symlinked_config_toml_stays_a_link`](../../tests/browser/browser_vimma_setup_v2_flow.ts),
  [`a_private_window_saves_nothing`](../../tests/browser/browser_vimma_setup_v2_flow.ts),
  [`the_page_cannot_name_a_key_or_value`](../../tests/browser/browser_vimma_setup_v2_flow.ts),
  [`the_host_judges_the_pressed_prefix_again`](../../tests/browser/browser_vimma_setup_v2_keys.ts),
  [`prefix_step_records_a_key_and_esc_goes_back_to_the_list`](../../tests/browser/browser_vimma_setup_v2_keys.ts),
  [`the host reads only one chord in Vimma's notation`](../../packages/vimma-core/test/setup-steps.test.ts),
  [`the saved passwords step writes save = true to keep and save = false to turn off`](../../packages/vimma-core/test/setup-steps.test.ts),
  [`the_saved_passwords_step_saves_its_choice_to_config_toml`](../../tests/browser/browser_vimma_setup_v2_essentials.ts),
  [`keeping_saved_passwords_offers_the_primary_password_dialog_when_none_is_set`](../../tests/browser/browser_vimma_setup_v2_essentials.ts),
  [`a_skipped_setup_leaves_saving_on`](../../tests/browser/browser_vimma_setup_v2_essentials.ts),
  [`an edit the file would not load with is refused, with the reason`](../../packages/vimma-core/test/config-set-keys.test.ts),
  [`adds [theme] before [theme.colors] when only the sub-table exists`](../../packages/vimma-core/test/toml.test.ts),
  [`route_add_waits_for_a_running_rewrite`](../../tests/browser/browser_vimma_workspace_routes.ts)
- F2. Every value **must** be validated, in config.toml and in every file it imports (F16); a
  broken file keeps the last good config and a bad
  value (such as a `javascript:` home page) is an error. An unknown key with no close match
  is left out with a warning and never reaches the resolved config (a key from a newer build);
  in `[updates]`, a boolean `check` elsewhere, a table's name under another table, and an agent
  CLI provider's program, command and secret keys, and a credential-looking name in `[agent]`,
  a provider or `[mcp]`, it stays an error, so a misplaced update opt-out fails closed and a
  secret is still pointed to login storage. Accepted risk: a key a newer build added to tighten
  something (in `[mcp]` or `[agent]`, say) is dropped by an older build while the rest of the
  same file applies, loosenings included; before, the older build refused the file and kept its
  previous config, which lacked that key too, so neither way enforced it. The same holds for a
  binding to an action with no close match in `[keys]` or `[modal.<mode>]`: only that binding
  is left out. Accepted risk: a key a newer file moves to a newer action, such as a
  `[modal.normal]` binding over a default sequence, keeps its default action in the older
  build, which the older build's previous keymap did too.
  [`in [keys] is a warning; the other bindings and the rest of the file apply`](../../packages/vimma-core/test/config-unknown-keys.test.ts),
  [`in a known table is a warning; the rest of the file applies`](../../packages/vimma-core/test/config-unknown-keys.test.ts),
  [`a program, command or secret in a CLI provider (M60)`](../../packages/vimma-core/test/config-unknown-keys.test.ts),
  [`an opt-out under a misspelt or misplaced table may mean check = false`](../../packages/vimma-core/test/updates.test.ts).
  A broken routes.toml keeps the last
  good routes while the rest of config.toml applies, and one never read well (a syntax error,
  a FIFO, a link to nothing) applies no rule and no `default_workspace` rather than
  config.toml's (routes-file decisions 3 and 5), unless the rules cached at the last change
  came from routes.toml: those are its last good read at a cold start. A routes.toml that is
  not a regular file is never opened, so it cannot block the reads of config.toml.
  [`broken text keeps the previous config active, unchanged`](../../packages/vimma-core/test/config.test.ts),
  [`a_broken_routes_toml_keeps_the_last_good_routes_and_config_toml_applies`](../../tests/browser/browser_vimma_routes_file.ts),
  [`a_routes_toml_never_read_well_applies_no_rule`](../../tests/browser/browser_vimma_routes_file.ts),
  [`workspace %s is an error`](../../packages/vimma-core/test/config.test.ts)
- F3. The config is **never** executed: no value is evaluated as code or run as a command. An
  agent CLI provider names only which supported CLI it is and its model; a `command`, `path`,
  `args` or `env` key in one is an error (M60).
  [`never builds code from text: no eval, Function or sandbox evaluation`](../../tools/security/test/chrome-source.test.ts),
  [`command, path, args and env in a cli provider are errors with their line`](../../packages/vimma-core/test/config-agent.test.ts)
- F4. `:route add` **must** write each value as one escaped TOML string, to the routes file
  only (routes.toml when it exists, else config.toml; it never creates routes.toml and never
  moves rules), and write nothing when the result would not parse or the file changed meanwhile.
  A file it cannot write is said so, with the lines to add by hand. It is reachable only from
  Vimma's own command line in a window with workspaces, never a private window, the agent role
  or a page. The host reaches `ConfigHost.addRoute` only through `host/host-services.mts`, which
  `vimma.js` fills (§21, D4); asked before that, it writes nothing.
  [`appendRouteText quotes a workspace name as a TOML string`](../../packages/vimma-core/test/routes.test.ts),
  [`appendRouteText refuses what would not parse, and says why`](../../packages/vimma-core/test/routes.test.ts),
  [`appendRouteFileText appends a quoted block and refuses a broken file`](../../packages/vimma-core/test/routes-file.test.ts),
  [`:route add into routes.toml writes the domain and workspace as given, or refuses (F4)`](../../packages/vimma-core/test/fuzz/routes.fuzz.test.ts),
  [`route_add_creates_a_private_config_toml`](../../tests/browser/browser_vimma_security_invariants.ts),
  [`route_add_writes_nothing_over_a_file_changed_meanwhile`](../../tests/browser/browser_vimma_routes_file.ts),
  [`route_add_to_a_read_only_config_toml_says_what_to_add_by_hand`](../../tests/browser/browser_vimma_routes_file.ts),
  [`route_add_in_a_private_window_writes_nothing`](../../tests/browser/browser_vimma_routes_file.ts),
  [`route_add_says_why_config_toml_refused_the_rule`](../../tests/browser/browser_vimma_workspace_routes.ts),
  [`test_before_it_is_provided_each_service_does_the_least`](../../tests/browser/browser_vimma_host_services.ts)
- F5. Reading `config.toml` **never** throws, hangs or changes a built-in prototype; nesting
  deeper than 32 levels is refused; a key, colour or modifier named like an `Object` member
  (`constructor`, `__proto__`) is unknown, never looked up; an accepted config holds only values
  its schema allows. Editing it never changes a built-in prototype either: `:siteunbind --save`
  and `:sitebind --delete` take the table's name from the page's host, which can be
  `__proto__` (a page at `http://__proto__/`), and edit that table as any other, in tables
  without a prototype. `ConfigHost` reads only a regular file (a FIFO would block every later
  read), of at most 1 MiB, with a byte cap in case it grows meanwhile, and as strict UTF-8; a
  file it does not read is an error in the status bar and the config in force stays. The same
  rules read every file config.toml imports (F16), the file `:source <file>` names, with its
  imports, and config.toml for the setup page's check. The poll
  hashes only what its stat found to be a regular file within that limit. Edits of config.toml
  read it under the same limit. Accepted risk: a file swapped between the stat and the read or
  the hash (for a FIFO, or a link to a device) can still block or run long, on IOUtils' one
  background queue; only someone who can already write the config folder can do that.
  [`a_file_over_1_mib_is_not_read`](../../tests/browser/browser_vimma_config_file_changes.ts),
  [`a_fifo_is_not_read_and_the_poll_goes_on`](../../tests/browser/browser_vimma_config_file_changes.ts),
  [`a_link_to_nothing_is_said_and_the_config_in_force_stays`](../../tests/browser/browser_vimma_config_file_changes.ts),
  [`a_file_that_is_not_utf8_is_said_and_the_config_in_force_stays`](../../tests/browser/browser_vimma_config_file_changes.ts),
  [`source_reads_its_file_as_config_toml_is_read`](../../tests/browser/browser_vimma_config_imports.ts),
  [`parseConfig never throws, on any text, and its result is well-formed`](../../packages/vimma-core/test/fuzz/config.fuzz.test.ts),
  [`an accepted config holds only what the schema allows`](../../packages/vimma-core/test/fuzz/config.fuzz.test.ts),
  [`huge and deeply nested files are refused or read in bounded time`](../../packages/vimma-core/test/fuzz/config.fuzz.test.ts),
  [`a workspace colour named after an Object member is an error, not a value`](../../packages/vimma-core/test/fuzz/config.fuzz.test.ts),
  [`a tab colour named after an Object member is skipped, not a value`](../../packages/vimma-core/test/fuzz/config.fuzz.test.ts),
  [`a [[tab_rules]] colour or key named after an Object member is skipped, not a value`](../../packages/vimma-core/test/fuzz/config.fuzz.test.ts),
  [`a prototype member name is never a key or a modifier: constructor, toString, __proto__`](../../packages/vimma-core/test/fuzz/keys.fuzz.test.ts),
  [`a table named __proto__ never reaches Object.prototype`](../../packages/vimma-core/test/site-keys.test.ts),
  [`nesting deeper than MAX_DEPTH, by dotted keys, headers or values, is refused at its line`](../../packages/vimma-core/test/toml.test.ts)
- F6. `bookmarks.toml` beside `config.toml` (spec: [bookmarks-file](../specs/bookmarks-file.md),
  mirrored into Places and written back as F7 says, on by default) is a file that may come from
  someone else's repository, and it drives writes to Places from the parent's main thread.
  Its values are URLs, never evaluated, and only `http`, `https`, `file`, `about`, and
  `javascript:` behind the gate below; every other scheme (`data:`, `chrome:`, `resource:`,
  `view-source:`, `blob:`, `jar:`, `place:`, …) is an error at its line. It **cannot** hold a
  setting, so a shared or pulled file cannot allow bookmarklets (D12); a `javascript:` line
  reaches Places only while the last `config.toml` that applied says `[bookmarks] bookmarklets =
"user"` or `"agent"` (a file with errors, or one `:source <file>` loaded, does not count), because a bookmark in Places
  runs from Firefox's own Library and toolbar (D13); with `"none"` the mirror neither adds,
  changes nor removes a `javascript:` bookmark, at any depth, also when a table is removed.
  Reading is bounded: a file over 4 MiB, or that is not a regular file (a FIFO would block the
  queue), is not read, and it is read with a byte cap; at most 20,000 bookmarks and folders (the
  folders paths make count) and 32 names per path; keys are built one level at a time and the walks over Places are iterative, so a 4 MiB
  file of either worst shape reads and plans in bounded time. Names refuse control,
  bidirectional and invisible characters; errors cut what they repeat to 80 characters; paths
  and table names are kept in `Map`s, so a title such as `__proto__` is an ordinary title. A
  file with an error, or a missing file (or a missing `config.toml` that held the tables), is
  never applied: both directions pause (D9), until the file reads or `:bookmarks forget`. The
  plan reaches only the tables' own folders: one claimed set across all tables, a base guid
  reused only inside a mirrored folder, and a folder from the stored base
  (`<profile>/vimma-bookmarks.json`, which a damaged or edited copy could point anywhere)
  trusted only at the Bookmarks Toolbar's top, inside another table's folder there, or as the
  workspace's own linked folder; bookmarks elsewhere are never read or written (Behaviour 21).
  A run that would delete more than 20 bookmarks, or more than half of a table's, whether the
  file dropped them or Sync and the Library added them, or any bookmark of a folder a table
  takes over without a base (also after a new or restored Places database), asks y/N first;
  the question never replaces an open prompt or command line nor opens while a page field has
  the keys, and ignores keys for 1 s as it appears; no answer applies nothing, and a yes approves the removals it showed and no more.
  Accepted risk: many small edits, each under the limits, are applied without a question
  (each says what it removed). Two devices with different files and Sync on both put each
  other's changes back; F7's loop guard stops that. No control-socket or MCP command reads or
  writes the file.
  [`refuses data: URLs, relative URLs, non-string values, inline tables and nested tables at their line`](../../packages/vimma-core/test/bookmarks-file.test.ts),
  [`refuses keys other than [bookmarks.<name>] tables in bookmarks.toml`](../../packages/vimma-core/test/bookmarks-file.test.ts),
  [`refuses a file over 4 MiB without parsing it`](../../packages/vimma-core/test/bookmarks-file.test.ts),
  [`titles __proto__ and constructor are ordinary titles`](../../packages/vimma-core/test/bookmarks-file.test.ts),
  [`javascript: lines are skipped below bookmarklets = "user", and those already in Places are kept`](../../packages/vimma-core/test/bookmarks-file.test.ts),
  [`parse never throws and an accepted file holds only valid lines`](../../packages/vimma-core/test/fuzz/bookmarks-file.fuzz.test.ts),
  [`javascript_lines_wait_for_bookmarklets_and_data_lines_never_reach_places`](../../tests/browser/browser_vimma_bookmarks_file.ts),
  [`a_broken_file_pauses_both_ways_and_names_the_line`](../../tests/browser/browser_vimma_bookmarks_file.ts),
  [`a_missing_file_pauses_and_forget_turns_the_mirror_off`](../../tests/browser/browser_vimma_bookmarks_file.ts),
  [`a_large_deletion_asks_and_n_applies_nothing`](../../tests/browser/browser_vimma_bookmarks_file.ts),
  [`a_table_over_a_folder_with_bookmarks_asks_under_write_back_none`](../../tests/browser/browser_vimma_bookmarks_file.ts),
  [`bookmarks_outside_mirrored_folders_are_untouched`](../../tests/browser/browser_vimma_bookmarks_file.ts),
  [`allows only http, https, file and about, and javascript: behind the bookmarklets gate`](../../packages/vimma-core/test/bookmarks-file.test.ts),
  [`a 4 MiB file of deep paths or of many folders reads and plans in bounded time`](../../packages/vimma-core/test/bookmarks-file.test.ts),
  [`one claimed set: a workspace folder dragged into another table's folder is moved back, not deleted`](../../packages/vimma-core/test/bookmarks-file.test.ts),
  [`a removed table keeps protected bookmarklets, also inside its folders`](../../packages/vimma-core/test/bookmarks-file.test.ts),
  [`a base folder outside the toolbar's top that is not the workspace's is not trusted`](../../packages/vimma-core/test/bookmarks-file.test.ts),
  [`outside additions put back count toward the large-deletion question`](../../packages/vimma-core/test/bookmarks-file.test.ts),
  [`the_question_waits_for_the_command_line_and_ignores_an_early_key`](../../tests/browser/browser_vimma_bookmarks_file.ts),
  [`bookmarks_toml_is_read_with_no_pref_set`](../../tests/browser/browser_vimma_bookmarks_file.ts)
- F7. Vimma writes the bookmarks file (spec: [bookmarks-file](../specs/bookmarks-file.md),
  Delivery slices 2 and 3): its own bookmark keys in a mirrored folder edit
  `bookmarks.toml` (or `config.toml`'s inline tables) first and Places after it, under
  `[bookmarks] write_back = "all"` (the default) or `"vimma"`, and under `"all"` a change made
  to a mirrored folder outside Vimma's keys (the Library, the star, an add-on, an import, Sync)
  is written too, merged three ways with the file and the base. The setting is read only from
  `config.toml` (D12), so a pulled file cannot turn writing on; with `"none"` the keys refuse,
  and in a private window they always refuse, so nothing done in private browsing reaches a file
  that may be committed. Outside changes carry no window, so the window a change came from is
  the focused one, followed up its openers to a browser window (the Library and the bookmark
  dialogs are windows of their own), the Library counting as the browser window that last opened
  or raised it (`PlacesCommandHook.showPlacesOrganizer`, which only focuses a Library already
  open, so its `opener` is not enough; a Library brought forward by clicking it keeps that window); when no browser window is found, or the check throws,
  the most recent browser window decides, so the check fails closed. Firefox's bookmark editors
  save after the user is done with them, by when another window may have the focus: the star's
  panel once it is hidden, which losing the focus does; the Library when a field loses the
  focus; the properties dialog after it closed. A change one of them saves counts as its own
  window's whichever window is focused when it lands: all three save through
  `PlacesUIUtils.BookmarkState`, and every dialog opens through
  `PlacesUIUtils.showBookmarkDialog` with its parent, so Vimma replaces both at run time (no
  upstream file changes) and, while a save for a private window is under way, counts every
  change as private. A panel's edits are the window's whose panel it is, a dialog's its
  parent's, and the Library's the window's that last opened or raised it. Beside that, a change
  counts as private while a private window's bookmark panel is open and for a second after it
  was hidden, whatever the panel's save goes through; and if the two could not be replaced
  (Firefox renamed them), every change counts as private while any private window is open. All
  of these only add to what counts as private. Under `"all"`, an addition
  or change from a private window, or from a Library or dialog a private window opened or
  raised, is never written (an addition stays in Places only, listed in the base's `local`
  list; a change is put back, or left in Places where putting a URL back would move a keyword
  set outside the file, as [bookmarks-tags-keywords](../specs/bookmarks-tags-keywords.md)
  Behaviours 6 and 14 say);
  removals are written, as they add nothing to the file. A run whose apply fails keeps Places'
  values in the base and keeps its pending put-backs for the run that follows, and the marks of
  what a private window made or changed are kept in the profile
  (`vimma-bookmarks-private.json`, guids only) until a run has handled them, so pending
  put-backs survive a restart. A change is marked with its window when it happens, also
  while the file or its table is paused, before the first run and under every `write_back`
  value, so changes made while the mirror is paused are attributed when it resumes. A run
  works on a snapshot of its marks and writes neither the file nor the base once the mirror
  has stopped; marks it did not handle stay for the next start. `:bookmarks forget`, a
  paused table and a base without tables keep the `local` list. `:bookmarks forget` also puts
  on it what the marks name at that moment (an addition, and a change whose title, URL or folder
  is no longer its line's: no run follows a forget to put it back), and the marks end there.
  Every plan leaves a listed item in Places with all it holds, under every `write_back` value,
  so the table that takes the folder over again writes no line for it, also where no merge
  runs. An item a private window moved out of the mirrored folders keeps its mark over every
  run, since no run changes it there and Places keeps what that window gave it, so a forget
  lists it too, a folder loose at the toolbar's top included. A table's own folder, a
  workspace's folder and the folder a table of the file takes at that moment are never listed,
  and the merge and the plan skip a table's folder that a stored list names (the merge also one at
  the toolbar's top that a table of the file is named after), while a takeover's merge keeps
  listing any other item there: with a table's folder kept, no
  line would find its bookmark and each run would make every line's again. For the same
  reason a listed folder is kept only down to a table's folder that was put inside it: that
  folder and what it holds stay its table's. The marks end only once the base of the forget is
  stored: when it cannot be written, they stay in the profile for the stored base, which still
  has its tables. The base in the profile
  (`vimma-bookmarks.json`) can hold a bookmark's current name, address and folder in Places
  beside its line's (`inPlaces`): after a run that stopped, until a run goes through, and while
  a bookmark is held, with or without a line (marked
  `held`, which `:bookmarks export` reads to leave out such a bookmark that a private window
  changed). It is a file of the
  same profile as `places.sqlite`, which holds the same values. Only the merge reads the
  field, to tell a bookmark that Places still has as the base says from one changed in
  Firefox. A later
  change to that bookmark itself from a normal window (its title, URL or folder; not a sort,
  which moves every bookmark of the folder) takes it off the `local` list and writes it; a
  folder made in a private window stays local with its contents. A run forgets only the window
  marks no event touched while it ran. Places holds a keyword, and a tag added through
  `Bookmarks.insert`, before it sends the event that marks it, so a run may read the value first:
  while a private window is in front as a run reads Places (as the event's mark would judge it),
  a URL's keywords and tags that changed since the last read and that no mark covers are read as
  the last read had them, so neither the base nor the file takes them; a later run reads them
  with their mark, or with no private window in front (core's `metaAsShown`, and `metaAfter` for
  Vimma's own writes). Places also holds an insert, a rename, a new URL and a move before it
  sends their event, so while a private window is in front as a run reads Places, each change to
  the tree since the last read that no event has confirmed is read as the last read had it (a
  new item left out unless its events name it and then read as they said, the earlier title,
  URL, folder and place, an item gone back in its place),
  and the event's run reads it with its mark (core's `treeAsShown`; a tree event confirms only
  the value it names, so an earlier event of the same field confirms nothing, and every tree
  event counts, Vimma's own writes included). A known limit: Sync's events name the values Places
  holds after its whole apply, so a change that lands while Sync applies is confirmed by them. A change that lands while Vimma writes to Places (a run's
  apply, a key's Places step, an export's renames) is told apart from Vimma's own writes by what
  each write sets, not only by the item it names, so a private window's change to the bookmark
  Vimma is writing at that moment is still put back. An add-on's write carries no window either and counts as
  the focused window's.
  What an outside change can put into the file is what Places holds in the mirrored folders,
  where the user, Sync or an add-on put it: the merge writes it through the same line writer and
  checks below, so a URL the file refuses (`data:`, `place:`, `chrome:`, a bookmarklet while
  `bookmarklets` is `"none"`), a path deeper than 32 names, or a hidden character never reaches
  the file; such an item stays in Places as it is and no run removes it. Names are cleaned as
  for the keys. Every outside removal of more than 20 bookmarks, or of more than half of a
  table's, asks y/N first in the window (D14, the same question rules as F6); `n`, `Esc` or no
  answer puts the removed ones back into Places from the file and writes the rest of the change,
  so declining never deletes, on this device or through Sync on others, what the same batch
  added. The guide warns, in its first paragraph,
  that every URL in a mirrored folder, Sync's included, goes into the file and every commit of
  it. A merge whose edit does not read back as merged, or a write that fails, writes nothing and
  pauses until the file changes, keeping Places' change; so does a file saved during the merge
  with a name the reader refuses (a control, bidirectional or invisible character, or a name over
  4,096 characters), refused up front at its line whether or not the merge edits the file, because such a name could share the merge's path
  key with another path and be rewritten as it (#2371); when both sides changed one bookmark
  the file wins; a removal on one side and a change on the other keeps the item. A Places item
  is taken for a base item whose guid Sync's dedupe replaced only when no table of the base
  holds its guid and the base guid is gone from Places, so a bookmark moved from another table, or a
  new one where a moved one was, is never taken for a base item that a removal in the file then
  deletes (#1434); likewise a table whose folder is gone is read from a top-level folder of its
  name only when no table of the base holds that folder's guid, so another table's subfolder
  moved to the toolbar's top never becomes the deleted table. When Places
  made a new database at start-up (a restored backup), the first run writes nothing back
  (D17). Writes: only the
  bookmarks file in `config.toml`'s folder (or the file its symlink points to, as for
  `config.toml`), through a temporary file in the same folder created empty, given the file's
  mode before any text goes in, and renamed over it; a link to nothing, or a file that is not a
  regular file, is never replaced, and a key never creates `bookmarks.toml` (only
  `:bookmarks export` does, F8). A file that changed while it was edited is edited again once
  from its new text, else nothing is written. Every edit, `config.toml`'s included, and every apply runs in one queue (D11), so no two
  edits read the same text. The line writer keeps every other byte and is verified: the edited
  text is read again and must hold exactly the lines meant, in order, with every other key of
  the file unchanged, and then must read as the mirror reads it, without an error, else nothing
  is written (D10). So Vimma never writes a URL the file refuses (`data:`, a scheme outside
  `http`, `https`, `file`, `about`), a `javascript:` URL unless `bookmarklets` is `"user"` or
  `"agent"`, a name with control, bidirectional or invisible characters (they are dropped from a
  page title first), a name over 4,096 characters, or a file over 4 MiB or 20,000 bookmarks and
  folders. Nothing reaches Places when the write fails. When the Places step of a change fails before it
  changed anything, the file and the base are put back; once part of it is in Places, the edit
  stays and a run brings Places to the file, so an item may end up twice but never nowhere
  (D18). A move out of the file whose Places step fails after an editor saved the file
  meanwhile writes the line back (else moves the bookmark to Other Bookmarks), and a base that
  cannot be saved after a file write (a full disk) is kept in memory while the change goes on,
  so neither leaves a bookmark in neither the file nor the base (#1347). A file over 4 MiB is
  not read for an edit either. A key's delete removes only the item
  its y/N named; a takeover of a folder that has bookmarks writes them into the table and
  deletes nothing (D7); the guide warns that a shared file's table can so take a personal folder's
  bookmarks into it. A bookmark put back three times in ten minutes (two devices with different
  files and Sync; under `"all"`, the file winning over Places' change of one bookmark, counted
  by its guid) pauses its table both ways with a notice and a status bar line, until the file
  changes (bookmarks-file decision 2).
  [`editBookmarkLines keeps every other byte, comments and CRLF line ends`](../../packages/vimma-core/test/bookmarks-edit.test.ts),
  [`editBookmarkLines refuses an edit whose result does not parse to the expected model`](../../packages/vimma-core/test/bookmarks-edit.test.ts),
  [`an edit of config.toml's inline tables keeps every other key`](../../packages/vimma-core/test/bookmarks-edit.test.ts),
  [`never writes a URL the file refuses, nor a bookmarklet below bookmarklets = user`](../../packages/vimma-core/test/bookmarks-edit.test.ts),
  [`an empty title is written as the URL, outer spaces trimmed, hidden characters dropped`](../../packages/vimma-core/test/bookmarks-edit.test.ts),
  [`the result is checked: over the line limit is refused`](../../packages/vimma-core/test/bookmarks-edit.test.ts),
  [`a bookmark put back three times in ten minutes trips its table`](../../packages/vimma-core/test/bookmarks-edit.test.ts),
  [`tasks run one at a time, in order; a failure does not stop the next`](../../packages/vimma-core/test/bookmarks-edit.test.ts),
  [`quick_add_writes_the_file_first_and_keeps_its_comments`](../../tests/browser/browser_vimma_bookmarks_file.ts),
  [`a_private_window_does_not_write_the_file`](../../tests/browser/browser_vimma_bookmarks_file.ts),
  [`a_change_being_put_back_stays_out_of_the_file_when_the_write_fails`](../../tests/browser/browser_vimma_bookmarks_file_meta.ts),
  [`write_back_none_refuses_vimma_keys_and_puts_library_changes_back`](../../tests/browser/browser_vimma_bookmarks_file.ts),
  [`a_bookmark_put_back_three_times_pauses_its_table`](../../tests/browser/browser_vimma_bookmarks_file.ts),
  [`config_and_bookmarks_edits_are_serialised`](../../tests/browser/browser_vimma_bookmarks_file.ts),
  [`a_table_over_a_folder_with_bookmarks_writes_them_into_the_table`](../../tests/browser/browser_vimma_bookmarks_file.ts),
  [`an_edited_file_keeps_its_mode_and_symlink`](../../tests/browser/browser_vimma_bookmarks_file.ts),
  [`a_dangling_link_or_a_fifo_is_never_replaced`](../../tests/browser/browser_vimma_bookmarks_file.ts),
  [`a_file_changed_during_an_edit_is_retried_once`](../../tests/browser/browser_vimma_bookmarks_file.ts),
  [`a_move_out_whose_places_step_fails_loses_nothing`](../../tests/browser/browser_vimma_bookmarks_file.ts),
  [`a_paused_table_refuses_wsdelete_and_makes_no_folder`](../../tests/browser/browser_vimma_bookmarks_file.ts),
  [`a_move_into_a_table_that_fails_partway_loses_nothing`](../../tests/browser/browser_vimma_bookmarks_file.ts),
  [`editBookmarkLines on any parsed file either refuses or yields the expected model`](../../packages/vimma-core/test/fuzz/bookmarks-file.fuzz.test.ts),
  [`many subtrees go into a table as one edit, within budget at 5,000 lines`](../../packages/vimma-core/test/bookmarks-edit.test.ts),
  [`an outside add, rename, URL change and removal are written, keeping comments`](../../packages/vimma-core/test/bookmarks-merge.test.ts),
  [`the file wins when both changed one bookmark; removed and changed keeps it`](../../packages/vimma-core/test/bookmarks-merge.test.ts),
  [`Places items the file cannot hold are kept in Places, never written or removed`](../../packages/vimma-core/test/bookmarks-merge.test.ts),
  [`a Places-only item (made in a private window) stays out of the file and is kept`](../../packages/vimma-core/test/bookmarks-merge.test.ts),
  [`a new item where a base item was is not that item when its guid moved to another table`](../../packages/vimma-core/test/bookmarks-merge.test.ts),
  [`an item moved from another table into a removed item's place is moved, not that item`](../../packages/vimma-core/test/bookmarks-merge.test.ts),
  [`a deleted table is not read from another table's subfolder of its name moved to the top`](../../packages/vimma-core/test/bookmarks-merge.test.ts),
  [`merging then parsing never loses an item present in either side, and settles`](../../packages/vimma-core/test/fuzz/bookmarks-merge.fuzz.test.ts),
  [`write_back_all_is_the_default_and_writes_a_library_change_after_a_burst`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a_sync_removal_of_many_asks_and_n_puts_them_back`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a_url_the_file_cannot_hold_stays_in_places_only`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a_private_window_change_is_not_written`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a_private_window_change_made_before_a_restart_is_not_written`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`changes_made_while_a_file_error_pauses_are_attributed_when_it_resumes`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a_change_made_under_vimma_while_paused_is_attributed_under_all`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a_later_change_from_a_normal_window_wins_after_a_pause`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a_change_made_in_a_paused_table_is_attributed_when_its_pause_ends`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`what_is_put_into_a_folder_made_during_a_pause_is_attributed_too`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`forget_keeps_what_the_file_does_not_take`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`forget_keeps_what_a_private_window_made_during_a_pause`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`forget_keeps_what_a_private_window_made_within_its_burst`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a_listed_item_stays_out_of_the_file_under_write_back_vimma`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`forget_keeps_a_private_rename_out_of_the_file`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a_keyword_whose_event_comes_after_a_run_read_it_is_withheld`](../../tests/browser/browser_vimma_bookmarks_file_meta.ts),
  [`a_keyword_whose_event_comes_late_without_a_private_window_is_written`](../../tests/browser/browser_vimma_bookmarks_file_meta.ts),
  [`a URL whose keyword differs from the last read keeps the last read's`](../../packages/vimma-core/test/bookmarks-meta-unconfirmed.test.ts),
  [`a URL a mark covers is read as Places has it`](../../packages/vimma-core/test/bookmarks-meta-unconfirmed.test.ts),
  [`a_change_whose_event_comes_after_a_run_read_it_is_kept_out`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a new title without its event is the earlier title`](../../packages/vimma-core/test/bookmarks-tree-unconfirmed.test.ts),
  [`a new item without its event is left out, with what it holds`](../../packages/vimma-core/test/bookmarks-tree-unconfirmed.test.ts),
  [`an item moved to another folder without its event goes back, in its earlier place`](../../packages/vimma-core/test/bookmarks-tree-unconfirmed.test.ts),
  [`an event for an earlier value of the same field confirms nothing`](../../packages/vimma-core/test/bookmarks-tree-unconfirmed.test.ts),
  [`an item added since the last read keeps what its events said`](../../packages/vimma-core/test/bookmarks-tree-unconfirmed.test.ts),
  [`a_private_reorder_before_forget_makes_no_second_copy`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`never lists a table's folder or a workspace's folder`](../../packages/vimma-core/test/bookmarks-forget.test.ts),
  [`lists a folder a private window renamed and moved loose to the toolbar's top`](../../packages/vimma-core/test/bookmarks-forget.test.ts),
  [`does not list a folder at the toolbar's top that a table of the file names now`](../../packages/vimma-core/test/bookmarks-forget.test.ts),
  [`a_private_folder_moved_to_the_toolbar_top_stays_out_after_forget`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a_folder_at_the_toolbar_top_a_table_names_is_not_listed_by_forget`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a takeover's merge keeps listing an item still loose at the toolbar's top`](../../packages/vimma-core/test/bookmarks-forget.test.ts),
  [`the plan takes over nothing of a listed item, and removes none`](../../packages/vimma-core/test/bookmarks-forget.test.ts),
  [`with a table's folder listed, no edit of the file makes a second copy`](../../packages/vimma-core/test/bookmarks-forget.test.ts),
  [`is still its table's, and its lines keep their bookmarks`](../../packages/vimma-core/test/bookmarks-forget.test.ts),
  [`forget_keeps_the_marks_when_its_base_cannot_be_saved`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a_later_rename_of_a_folder_from_a_normal_window_wins_after_a_pause`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a_run_that_a_stop_overtakes_writes_nothing_and_keeps_its_marks`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`stays listed and kept while its table is paused`](../../packages/vimma-core/test/bookmarks-held.test.ts),
  [`a name the reader refuses fails the merge at its line, also when nothing is edited`](../../packages/vimma-core/test/bookmarks-merge-edges.test.ts),
  [`a_name_the_reader_refuses_fails_the_write_and_is_left_as_written`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a_private_window_change_during_an_apply_is_not_written`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a_private_rename_of_the_bookmark_an_apply_renames_is_not_written`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a_normal_rename_of_the_bookmark_an_apply_renames_is_written`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a_private_change_during_a_keyed_move_out_is_not_written`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a_library_change_from_a_normal_window_is_written_beside_a_private_one`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a_private_windows_bookmark_panel_saves_after_a_normal_window_is_focused`](../../tests/browser/browser_vimma_bookmarks_file_panel.ts),
  [`a_change_while_a_private_windows_bookmark_panel_is_open_is_not_written`](../../tests/browser/browser_vimma_bookmarks_file_panel.ts),
  [`a_private_windows_library_field_saves_after_a_normal_window_is_focused`](../../tests/browser/browser_vimma_bookmarks_file_panel.ts),
  [`a_private_windows_bookmark_dialog_saves_after_a_normal_window_is_focused`](../../tests/browser/browser_vimma_bookmarks_file_panel.ts),
  [`a_normal_windows_bookmark_panel_change_is_written`](../../tests/browser/browser_vimma_bookmarks_file_panel.ts),
  [`a_library_whose_normal_window_closed_still_writes`](../../tests/browser/browser_vimma_bookmarks_file_panel.ts),
  [`the_loop_guard_holds_across_two_simulated_devices`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a_move_out_whose_places_step_fails_and_whose_line_cannot_go_back_loses_nothing`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a_base_that_cannot_be_saved_after_a_move_out_loses_nothing`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`a_mixed_sync_batch_answered_n_or_not_at_all_keeps_its_additions`](../../tests/browser/browser_vimma_bookmarks_file_outside.ts),
  [`keepRemovals puts removals back and still writes the batch's additions, renames and moves`](../../packages/vimma-core/test/bookmarks-merge.test.ts)
- F8. `:bookmarks export` writes Places' workspace folders to a new `bookmarks.toml` (spec:
  [bookmarks-file](../specs/bookmarks-file.md) Behaviour 17, Delivery slice 4). It writes through the same writer and queue as F7 (D11): a new file is created mode
  0600 in a 0700 folder, never over a link to nothing or a file that is not a regular file. An
  existing file is replaced only by `:bookmarks export!`, after a y/N that says what the file
  holds, after a 1 s key settle, and only while it still holds the text the question
  described. Right before the replace, its old text is written, the same way, to a backup that
  is always a new 0600 file (`bookmarks.toml.bak`, then `.bak.2`, … one past the highest number
  beside it), never over an existing file, whatever its type or mode; none is written when the
  newest backup already holds that text or when the file changed since the question. Nothing is
  replaced when the backup fails, and backups are never overwritten, so a line only the file
  held (a bookmarklet the settings keep out of Places, a table of a paused mirror) stays in one
  even across later `export!`s. The export is checked as the line writer's edits are:
  the text is read again and must hold exactly the tables and items meant, with no error, else
  nothing is written; a `data:` URL, a scheme the file refuses, a name it cannot hold and items
  deeper than 32 folders are left out and counted, and names are cleaned as in F7. A
  `javascript:` bookmark is exported whatever `bookmarklets` says, because it is already in the
  user's Places; it reaches Places from the file only under F6's rule. Bookmarks outside the
  workspaces' folders are not exported, so the Menu, Other Bookmarks and loose toolbar bookmarks
  never reach a file that may be committed; each table's folder is the one the mirror's next load
  takes (D6, shared code), and a table the base already mirrors is exported from its folder even
  without a workspace, so `export!` never drops a table whose bookmarks the mirror
  would then delete. A private window exports nothing, and an export asked for in a normal
  window writes nothing a private window made or changed in a mirrored folder (Behaviour 12),
  because it reads all of Places while F7's runs write only their own edits: an item the base
  lists as a private window's, or that a mark not yet handled names, is left out with all it
  holds and counted in the notice, also after `:bookmarks forget`; an item one changed is
  written as its base line had it, by name, URL and folder, wherever Places has it now, and
  left out when no line knows it, so that `export!` of a file that stopped reading (the way to
  repair it) holds what the file last agreed on. The run of the new file then treats the
  change as a run treats any private window's change: it puts a new title or URL back, and
  under `"all"` it writes a move into a folder a private window made, or out of the table, as
  the line's removal, without the private window's title or URL (the backup keeps the line).
  A bookmark with a line inside a folder that is left out is written by that line too, so no
  line of the file's own is dropped. A left-out item takes no name, so no `(2)` shows that it
  exists. The export reads keywords and tags as a run does, without what the base withholds and
  what a private window gave since, and writes inline tables for the bookmarks that have any;
  with the mirror stopped after the export was queued, it writes URL strings, as nothing then
  marks a private window's keywords and tags. An
  export or a `:bookmarks forget` typed right after a start waits until
  that start has read the marks the profile kept, because `active` is set before Places is
  ready and the marks read before that would be empty. A later change to the bookmark from a normal
  window makes it an ordinary one, as for the mirror. Limit: the marks exist only while a table
  mirrors the folder, so what a private window did in a folder before any file mirrored it, in
  a workspace's folder that the current file has no table for (which `export!` brings into the
  file), or between `:bookmarks forget` and the next file, is exported like any other bookmark; an item's
  place among its folder's items is Places'. The only Places writes are renames of
  exported items to the names the file holds (Behaviour 15); an item left out stays, and the
  first load asks before it would delete it (Behaviour 18). Agents cannot reach it: the agent
  role's `vimma_keys` refuses `:` (mcp-drive D9).
  [`export: one table per linked workspace, in the order given, Places order inside`](../../packages/vimma-core/test/bookmarks-export.test.ts),
  [`export: data: left out and counted; other schemes the file refuses too; javascript: kept`](../../packages/vimma-core/test/bookmarks-export.test.ts),
  [`export: more bookmarks and folders than the file holds is refused`](../../packages/vimma-core/test/bookmarks-export.test.ts),
  [`export then parse gives the same model: an exported file reads back without an error`](../../packages/vimma-core/test/fuzz/bookmarks-file.fuzz.test.ts),
  [`export_writes_one_table_per_workspace_and_opens_it`](../../tests/browser/browser_vimma_bookmarks_export.ts),
  [`a_data_bookmark_is_left_out_and_never_deleted`](../../tests/browser/browser_vimma_bookmarks_export.ts),
  [`export_refuses_an_existing_file_and_export_bang_replaces_it_after_yes`](../../tests/browser/browser_vimma_bookmarks_export.ts),
  [`a_file_changed_while_export_bang_asks_is_not_replaced`](../../tests/browser/browser_vimma_bookmarks_export.ts),
  [`a_private_window_does_not_export`](../../tests/browser/browser_vimma_bookmarks_export.ts),
  [`export_bang_leaves_out_a_bookmark_a_private_window_made`](../../tests/browser/browser_vimma_bookmarks_export.ts),
  [`export_bang_of_a_file_with_an_error_writes_no_private_change`](../../tests/browser/browser_vimma_bookmarks_export.ts),
  [`export_bang_right_after_a_start_waits_for_the_kept_marks`](../../tests/browser/browser_vimma_bookmarks_export.ts),
  [`forget_right_after_a_start_waits_for_the_kept_marks`](../../tests/browser/browser_vimma_bookmarks_export.ts),
  [`export: an item the base lists as a private window's is left out with all it holds`](../../packages/vimma-core/test/bookmarks-export-private.test.ts),
  [`export: an item a private window changed is written as its line had it, where Places has it`](../../packages/vimma-core/test/bookmarks-export-private.test.ts),
  [`export: an item a private window changed that has no line is left out with all it holds`](../../packages/vimma-core/test/bookmarks-export-private.test.ts),
  [`export: an item a private window moved is written in its line's folder, also from outside the table`](../../packages/vimma-core/test/bookmarks-export-private.test.ts),
  [`export: a keyword or tag that is withheld, or that a private window gave since the last run, is not written`](../../packages/vimma-core/test/bookmarks-export-private.test.ts),
  [`export_writes_tables_for_bookmarks_with_keywords_or_tags`](../../tests/browser/browser_vimma_bookmarks_file_meta.ts),
  [`writes nothing a private window gave, and keeps the lines of the file's own`](../../packages/vimma-core/test/fuzz/bookmarks-export-private.fuzz.test.ts),
  [`export_bang_twice_keeps_every_older_file_in_a_backup`](../../tests/browser/browser_vimma_bookmarks_export.ts),
  [`a_backup_is_a_new_0600_file_beside_a_fifo_or_a_wider_backup`](../../tests/browser/browser_vimma_bookmarks_export.ts),
  [`a_failed_replace_after_the_backup_keeps_the_file`](../../tests/browser/browser_vimma_bookmarks_export.ts),
  [`the_export_bang_question_ignores_a_key_typed_as_it_appears`](../../tests/browser/browser_vimma_bookmarks_export.ts),
  [`export: the base's folder wins over the workspace's link, as at the mirror's first load`](../../packages/vimma-core/test/bookmarks-export.test.ts),
  [`export: many items of one name are named in linear time`](../../packages/vimma-core/test/bookmarks-export.test.ts)
- F9. `routes.toml` beside `config.toml` (spec: [routes-file](../specs/routes-file.md)) holds the
  `[[routes]]` rules and `[routing] default_workspace` when it exists, so it decides which
  workspace, and so which cookies, a site or another program's link opens in. It carries
  exactly `config.toml`'s trust: a local file you create, edit or pull from a repository of
  your own (Vimma never creates it), located beside `config.toml`'s path (not a symlink's
  target). When it exists it owns `[routing]` too: config.toml's `default_workspace` is ignored. It holds only `[[routes]]` and
  `[routing]`, every other key is an error at its line, it is read only when it is a regular
  file of up to 1 MiB, and its
  rules are checked by the same `validateRoutes` as `config.toml`'s, so every routing
  guarantee (02 R6 to R10, 12 M24) holds whichever file holds them. Nothing in it is executed.
  [`parseRoutesFile reads [[routes]] and [routing] as config.toml does`](../../packages/vimma-core/test/routes-file.test.ts),
  [`parseRoutesFile refuses another top-level key at its line`](../../packages/vimma-core/test/routes-file.test.ts),
  [`parseRoutesFile refuses a file over 1 MiB`](../../packages/vimma-core/test/routes-file.test.ts),
  [`routes_toml_rules_apply_and_config_toml_rules_are_ignored_with_a_warning`](../../tests/browser/browser_vimma_routes_file.ts),
  [`routes_toml_is_found_beside_a_symlinked_config_toml`](../../tests/browser/browser_vimma_routes_file.ts),
  [`a_fifo_or_a_dangling_link_named_routes_toml_is_an_error`](../../tests/browser/browser_vimma_routes_file.ts),
  [`a_symlinked_routes_toml_is_followed_and_a_large_one_refused`](../../tests/browser/browser_vimma_routes_file.ts),
  [`a_broken_routes_toml_at_start_keeps_the_cached_routes_toml_rules`](../../tests/browser/browser_vimma_routes_file.ts)
- F10. The folder `apis/` beside `config.toml` (spec: [agent-apis](../specs/agent-apis.md),
  behaviours 2 to 4, 22 to 29 and 68 to 73, decisions 27 and 59 to 61) holds the services agents
  may call, one file `<name>.toml` each. Vimma reads the first 32 `.toml` files in name order,
  each as `routes.toml` is (a regular file of up to 64 KiB, strict validation, every error at its
  line), and a file with an error puts only
  its own service out of force. `apis.toml` is not read. Any other file of the folder is read
  only when a service's `spec` names it. The view of `:api` (behaviour 60) shows the values of a
  file with an error that passed their own checks, escaped, for the user to read; none of them
  is in force.
  [`a file with an error keeps the values that passed their own checks`](../../packages/vimma-core/test/apis-file.test.ts)
  - **A proposal's file.** Vimma creates a file there **only** after the user's `k` to an
    agent's proposal (12-agents-mcp.md M73) or the user's `:api keep <name>` of a service tried
    from one (no second question, because the user typed it; its notice names the `base` it
    wrote): `apis/<name>.toml` of exactly four lines, `spec`, `base`, `write = false` and
    `proposed = true`; or after the user's `k` on the question of `:api add <address>`: the
    same lines without `proposed`, since the address came from the user (Delivery 10,
    behaviours 32 and 33), and `auth = "token"` with the `token_header` the description's
    `securitySchemes` name when they name a bearer token, an OAuth or OpenID Connect access token
    or a key in a header (behaviour 46), `auth = "token"` with the `token_query` they name for a
    key in a query parameter, or `auth = "basic"` for basic authentication (behaviour 53): the
    converter keeps only each scheme's kind and a header or parameter name that is an RFC 9110
    token of at most 64 characters, `token_header` is held to the file's own rule (no header
    that routes or frames the request or that the browser sets), `token_query` to its own (RFC
    3986 unreserved characters, at most 64), and the question shows it before `k`.
    [`a kept file holds the auth and token_header it shows, and a proposal never does`](../../packages/vimma-core/test/api-propose.test.ts) These decide where in a request the user's token
    goes, never where the request goes, which stays `base`; a proposal never writes them
    (`proposalFile` refuses `auth` with `proposed`). A `t` writes nothing: the tried service lives in memory only, and so
    does its index; and no `k` or `:api keep` writes a file while another try of that name
    runs. `:api add` holds its address to a proposal's `spec` rules and takes `base` from the
    one absolute `https` server of the description that passes `checkBase`, or, when the
    description names no absolute server, from its own origin with a relative server's path;
    when every absolute server fails it refuses rather than fall back to the description's
    origin, and when the servers name several addresses or a template it lists them and takes
    none, so that the user types the one meant after the address, held to `checkBase` too.
    It asks with both shown whole before anything is written or sent, and takes no key
    within Firefox's dialog delay (`security.dialog_enable_delay`) of the question showing, nor
    `T` or `K` for `t` or `k`, since the question follows a download during which the user may
    type elsewhere. `:api add` with no address (behaviour 77) takes the selected tab's address,
    as the browser holds it and without its fragment, only when the tab's document was loaded
    as `application/json` or `application/<x>+json`, never in a private window and never from a
    tab of the agent workspace or a conversation's container, where an agent may have chosen
    the address and would get a file without `proposed`. The address then meets the same
    `spec` rules and the same download as a typed one: what the tab shows is never read, so a
    page cannot hand Vimma a description other than what Vimma's own request gets. Not
    covered: a page that opened the JSON tab with `window.open` can point it at another https
    JSON address until Enter is pressed; the question then shows that address whole, and the
    user's answer is the check, as for a typed address. A tab the user moved out of the agent
    workspace counts as the user's own.
    [`api_add_without_an_address_takes_the_json_tabs_address`](../../tests/browser/browser_vimma_agent_apis_add_tab.ts),
    [`api_add_without_an_address_refuses_a_tab_without_a_json_description`](../../tests/browser/browser_vimma_agent_apis_add_tab.ts),
    [`api_add_without_an_address_refuses_an_agent_tab_and_a_private_window`](../../tests/browser/browser_vimma_agent_apis_add_tab.ts)
    No agent command or page reaches `:api add` or `:api keep`, within what
    `:control on` grants (S13). The name is 1 to 32 of `a`-`z`, `0`-`9` and
    `-` and is the file's name, so it cannot hold a path; `spec` and `base` are `https`
    addresses that pass `checkBase` (no local host, no user name, query, fragment, `%`, double
    quote, backslash, space or control) in the form it writes them, serialised by Vimma as TOML
    strings. A proposal's `purpose` (Delivery 11) is 1 to 120 characters on one line, with no
    control, format character (bidirectional controls included), line or paragraph separator or
    filler that draws nothing, and its `only` at most 16 tags or paths of a service file's form
    (decision 26) held to the same characters, each checked by the socket's validator, by
    `vimma-ctl` and again in the browser, and serialised by Vimma as TOML strings. Every entry of
    `only` must keep an operation of the description, so an entry is one of its tags or a path
    prefix of its paths, never other text; `purpose` is the one free text of an agent's that
    reaches a file, so it is shown to the user in the question and `:api` and never in a tool
    result, and neither is `only`.
    [`purpose_is_in_no_tool_result`](../../tests/browser/browser_vimma_agent_apis_purpose.ts),
    [`the_kept_file_records_purpose_and_only`](../../tests/browser/browser_vimma_agent_apis_purpose.ts)
    No comment, summary, token, `auth`, `read_ops`, `sites` or other text from the agent or the
    description reaches the file. The text is checked to read back
    as exactly that read-only, proposed service, and written into a 0600 temporary file in the
    folder that is moved into place only when no file or link has the name, checked inside the
    edit queue immediately before the move (`IOUtils.move` with `noOverwrite`, which is a check
    and then `rename()`, not an atomic no-replace), so a file the user or a sync made before
    that check is never replaced; a local writer that creates the name in the instant between
    the check and the rename is outside this guarantee, as any local process with write access
    to the folder is (§11);
    a name any file of the folder already has, one with an error included, is refused before
    the question. The folder is created with mode 0700 when it is missing; a folder the user
    made keeps its mode. This is the one write of F1 whose values an agent chose, and a page may
    have steered that agent; it stays within F1's intent because the yes answers a question that
    shows each value whole, the values are validated to a fixed shape and serialised by Vimma,
    the other lines are fixed, and the write creates a new file and never changes one. The
    question is asked only in a normal window, so nothing is written from a private window.
  - **Removing and restoring.** `:api remove <name>` and `d` in `:api list` are the user's,
    typed on the command line or pressed in Vimma's own list, neither of which agent keys or
    pages reach (mcp-drive D9), within what `:control on` grants (full control's `send-keys`
    presses trusted keys, so it can type the command and its `y`, as it can any command: S13);
    no agent command removes, restores or renames a file. A removal moves only the files its
    question named, and the folder holds at most 32 service files when a proposal's file is
    created, counted again inside the queue. After one `y` to a question that names the files, Vimma renames the
    service's own file, and `<name>.json` when the service's `spec` names exactly that file in
    the folder, to `<file>.removed` (or `.removed.<n>`, never over an existing copy); it deletes
    nothing and moves no other file. A symlink is moved as a link, so the file it points to is
    never touched. `:api restore <name>` moves the newest copy back, never over a file of that
    name (checked as above). The service's token is forgotten on removal (12-agents-mcp.md M71);
    when the login store cannot forget it (a refused primary password), the notice says so as an
    error and names `:api token <name> --forget`. Every agent's allowance for a service and each
    connection's record of its proposal end when its name leaves the services in force, however
    it left (removed, deleted by hand, broken), so a file of that name later asks as a new one.
    File names from the folder are shown with control, format and bidi characters escaped.
  - **Renaming.** `:api rename <old> <new>` is the user's, typed on the command line as above,
    and asks nothing, because the user typed both names and nothing is lost. It moves
    `apis/<old>.toml` to `apis/<new>.toml` with `IOUtils.move(…, { noOverwrite: true })` inside
    the one queue, after checking there that nothing has the new name (a link included) and that
    the file still reads as the service in force when the command ran, so a file changed since
    the folder was read is not moved under a name chosen for what it was. The new name follows
    the rule for a service's name, so the move stays in the folder; it is refused when any file
    of the folder, a try or a stored token already has it, and while the folder holds more than
    32 service files. The file's content and mode are unchanged, `proposed` included; a link is
    moved as a link, and a link at the new name, one to nothing included, is never replaced (up
    to the same check-then-rename window as a proposal's file). When the token cannot be moved
    (12-agents-mcp.md M71), the file is moved back, with the same check, and a notice that names
    both files says so if that fails; a file that took the old name meanwhile is then said as a
    new file. The old name's
    allowances and records end as for a removal, since its name leaves the services in force;
    the new file is added to `vimma/apis-seen.json` before the move, so the rename is not said
    as a new file.
    [`rename_moves_the_file_its_token_and_its_seen_record_and_keeps_the_index`](../../tests/browser/browser_vimma_agent_apis_rename.ts),
    [`rename_is_refused_for_a_taken_name_a_bad_name_an_unknown_name_and_a_try`](../../tests/browser/browser_vimma_agent_apis_rename.ts),
    [`a_token_that_cannot_be_moved_moves_the_file_back`](../../tests/browser/browser_vimma_agent_apis_rename.ts),
    [`a_failed_move_back_is_said_and_the_newcomer_is_announced`](../../tests/browser/browser_vimma_agent_apis_rename.ts),
    [`a_link_moves_as_a_link_and_one_at_the_new_name_is_never_replaced`](../../tests/browser/browser_vimma_agent_apis_rename.ts),
    [`rename is refused for a try, a broken file, a taken name and a full folder`](../../packages/vimma-core/test/api-list.test.ts)
  - **Line edits.** `:api confirm <name>` (after a `y` to a question in Vimma's own question
    line that shows `base` and `spec` whole), `:api set <name> write on|off`,
    `:api set <name> write_allowance on|off`,
    `:api set <name> on|off`, `:api set <name> purpose|sites|max_chars|only|base` (`base` after a `y` to a
    question that shows the old and the new address whole), and the masked field of
    `:api token <name>` on a kept service without `auth = "token"` (once a token is entered)
    each rewrite one line of that service's file: `proposed` removed, `write`,
    `write_allowance` or `enabled` set,
    one of the keys of behaviour 57 set or, for `sites` with no host, removed, or
    `auth = "token"` added (behaviours 43 to 45, 57 and 58, decisions 38, 50 and 51). They are
    the user's, typed on the command line or answered in Vimma's own interface, which agent
    keys and pages do not reach (mcp-drive D9), within what `:control on` grants (S13); no
    agent command or question leads to one. Each value is held to the file's own rules
    (`serviceValueProblem`, `checkBase`) before anything is asked or written, and serialised by
    Vimma as a TOML string, integer, boolean or one-line array of strings. `editServiceFile`
    changes only these keys (`proposed`, `write`, `write_allowance`, `enabled`, `auth`, `token_header`,
    `purpose`, `sites`, `max_chars`, `only`, `base`), each on a plain `key = value` line, an
    array only when it is on one line, which it rewrites in place with its comment, removes
    whole, or adds where the file's top level ends (above `[headers]`, which it keeps byte for
    byte); `spec`, `read_ops` and `[headers]` stay edits by hand, but for the narrowing of a
    recorded file's `read_ops` that a `y` to a new recording's diff makes (RA13), which removes
    ids and is refused when it would add one. The result is
    parsed again and must equal the old file with that change and read as a service, or
    nothing is written. `only -<entry>` never removes the last entry, because a file without
    `only` keeps every operation and a command that reads as narrowing must not widen;
    `only +<entry>`, `base` and `on` are the forms that can widen what agents reach, and each
    says what is now in force: `only`'s notice the operations before and after when the
    description's index is cached (it is never downloaded for the notice), `on`'s notice that
    agents can find and call the service again, `base`'s question both
    addresses whole and, when the origin moves, that the token stays bound to the old one
    (12-agents-mcp.md M71). `:api keep <name>` of a widening an agent tried (Delivery 11,
    behaviour 55, decision 48) rewrites the `only` and `purpose` lines of any service file, one
    the user wrote included, with the values the widening's question showed: the list in force
    with the new entries after it, each a tag or path of the description (12-agents-mcp.md
    M73), and the new purpose held to its fixed shape; for this edit alone a list written over
    several lines becomes one line, and one the scan cannot read (a multi-line string in it) is
    refused with the line to set by hand. No answer to an agent's question rewrites a published
    service's file: a widening's question offers `t` and `n` alone, and the gate refuses `k` on
    it. A kept recorded service's widening also offers `k`, which makes this same edit (and
    `write`'s, RA8 in 23-recorded-apis.md), with the ids its question named, each one Vimma
    recorded (recorded-apis decision 70). One exception (F11, M87): the user's `y` or `n` to the
    sign-in question of
    a recorded service adds or rewrites that file's `shared_sign_in` line alone, a boolean
    whose text Vimma chooses, so no value of an agent's is written; it goes through this same
    edit and its checks. `shared_sign_in` is one of the keys `editServiceFile` changes, and
    `shared_sign_in on` one of the forms that can widen what agents reach, with a notice that says
    whose sign-in every conversation's calls of the service then use. The write runs in the
    one queue through `writeFileNow` (the file's mode kept, a symlink's target replaced through
    a temporary file, refused when the text changed between its read and the rename), only
    while the file still reads as the service the command or question was about, never on a
    file with an error, a file that is gone, or from a private window, where `:api` does
    nothing. `write on` is refused while the file carries `proposed = true`, so a service whose
    origin an agent chose reads only until the user has looked at it with `:api confirm`.
    [`confirm, set write and set auth each rewrite one line and keep the rest`](../../packages/vimma-core/test/apis-file.test.ts),
    [`a line the edit cannot rewrite safely, a broken file and other keys are refused`](../../packages/vimma-core/test/apis-file.test.ts),
    [`api_confirm_shows_base_and_removes_the_marker_on_y`](../../tests/browser/browser_vimma_agent_apis_commands.ts),
    [`api_set_write_rewrites_one_line_and_is_refused_before_confirm`](../../tests/browser/browser_vimma_agent_apis_commands.ts),
    [`each form of set rewrites one line and keeps the rest`](../../packages/vimma-core/test/apis-file.test.ts),
    [`an array over several lines, and a value the rules refuse, are never written`](../../packages/vimma-core/test/apis-file.test.ts),
    [`set only removes or adds one entry and refuses to remove the last`](../../packages/vimma-core/test/apis-file.test.ts),
    [`api_set_writes_purpose_sites_max_chars_and_only_with_a_notice`](../../tests/browser/browser_vimma_agent_apis_set.ts),
    [`api_set_base_asks_with_both_addresses_and_leaves_the_service_without_a_token`](../../tests/browser/browser_vimma_agent_apis_set.ts),
    [`api_set_is_refused_on_a_tried_service_a_broken_file_and_in_a_private_window`](../../tests/browser/browser_vimma_agent_apis_set.ts),
    [`api_token_on_an_auth_none_service_sets_auth_when_a_token_is_entered`](../../tests/browser/browser_vimma_agent_apis_commands.ts),
    [`api_add_shows_how_the_description_signs_in_and_keeps_it`](../../tests/browser/browser_vimma_agent_apis_commands.ts),
    [`no_agent_command_runs_confirm_set_or_keep`](../../tests/browser/browser_vimma_agent_apis_commands.ts),
    [`a widening's keep rewrites only and purpose and keeps every other line`](../../packages/vimma-core/test/apis-file.test.ts),
    [`api_keep_writes_a_widening_to_a_hand_written_file`](../../tests/browser/browser_vimma_agent_apis_purpose.ts)
  - **`[headers]`** (Delivery 14, behaviour 52) is the one table a service file may hold: at
    most 8 header names (RFC 9110 tokens of at most 64 characters, each once in any case) with
    string values of 1 to 256 printable ASCII characters, so no value can carry a line break
    that starts another header and none is empty, which Necko drops after `:mcp request` showed
    it; `__proto__` is no name. Vimma sends them with every request of the service, to `base`
    alone (12-agents-mcp.md M70). Because the file may be published or synced and decision 6
    keeps secrets out of it, a name that looks like a credential is an error at its line that
    names `token_header`: `Authorization`, `Cookie`, any name with `auth`, `token`, `key`,
    `secret`, `session`, `passw`, `passphrase`, `credential`, `signature`, `csrf`, `jwt` or
    `bearer` in it, and the name `token_header` holds; so is a name the browser sets or that
    routes or frames the request (the list `token_header` is held to, which holds the
    method-override names and those some servers route by, such as `X-Original-URL`). A file with
    such an error puts its own service out of force, as any error does. Vimma never writes the
    table: no proposal, `:api add`, `:api keep`, `:api set`, `:api confirm` or token step
    writes it, and the edits above keep it as it is, adding a key above it. Not covered: a
    credential under a name that contains none of those words is taken, and the guide says
    that a credential belongs in `:api token`; and a file synced or copied in can carry a
    header that picks an account or a tenant, which the notice of a new file (below) does not
    show, since it names only `base`: a write's question says that headers go with it, and its
    `:mcp request` shows them (12-agents-mcp.md M72).
    [`a headers table refuses names that look like credentials`](../../packages/vimma-core/test/apis-file.test.ts),
    [`a command keeps the headers table and adds a key above it`](../../packages/vimma-core/test/apis-file.test.ts),
    [`the file a proposal writes reads back as the same read-only, proposed service`](../../packages/vimma-core/test/api-propose.test.ts),
    [`a_headers_table_that_holds_a_credential_puts_the_service_out_of_force`](../../tests/browser/browser_vimma_agent_apis_headers.ts)
  - **A file Vimma did not write** is said once in a notice with its `base` when its name first
    appears; the names seen are kept in the profile (`vimma/apis-seen.json`, mode 0600), never
    in the folder, and only while the file is there, so a file that goes and comes back is said
    again. A change to a seen file's content is not said: the file is the user's, as
    `config.toml` is. The files Vimma writes, moves or removes (a kept proposal, `:api add`,
    `:api keep`, `:api rename`'s two names, `:api remove`, `:api restore`) are held until the
    write has read the folder again: a poll that listed the folder before the write and lands
    during it neither drops such a name from the seen record nor says a file of that name. When
    the write ends, each held name is checked against the folder as last read: a file there but
    not seen, one that took the name meanwhile and is not Vimma's, and a name seen but no longer
    there, which would leave a later file of that name unsaid, each make Vimma read the folder
    again, so the first is said once and the second leaves the record. A file of a held name is
    in force while the write runs (a removal or rename can wait on the login store's primary
    password) and is said when it ends. One notice names at most five files and counts the
    rest; the files past the 32nd are listed up to 32 more, then counted in one row. The folder
    is trusted as `config.toml` is: a file put there by hand, a sync or a repository is in force
    at once, which the guide says, with the advice to bring such files only from a repository
    one controls.
    [`the file a proposal writes reads back as the same read-only, proposed service`](../../packages/vimma-core/test/api-propose.test.ts),
    [`a file of that name is never replaced, whatever it holds`](../../packages/vimma-core/test/api-propose.test.ts),
    [`a proposal's file holds the name, spec and base as given, or nothing is written`](../../packages/vimma-core/test/fuzz/apis.fuzz.test.ts),
    [`no service file text makes the parser throw`](../../packages/vimma-core/test/fuzz/apis.fuzz.test.ts),
    [`a removed copy never takes the name of an earlier one, and restore takes the newest`](../../packages/vimma-core/test/apis-file.test.ts),
    [`the_yes_writes_a_private_read_only_entry_marked_proposed`](../../tests/browser/browser_vimma_agent_apis_propose.ts),
    [`the_file_holds_no_text_but_the_three_values_and_the_fixed_keys`](../../tests/browser/browser_vimma_agent_apis_propose.ts),
    [`a_proposal_never_changes_an_existing_entry`](../../tests/browser/browser_vimma_agent_apis_propose.ts),
    [`a_broken_file_or_one_made_meanwhile_is_never_replaced`](../../tests/browser/browser_vimma_agent_apis_propose.ts),
    [`a_kept_proposal_creates_its_own_file_and_never_replaces_one`](../../tests/browser/browser_vimma_agent_apis_folder.ts),
    [`api_keep_writes_the_tried_service_after_the_try_ended`](../../tests/browser/browser_vimma_agent_apis_try.ts),
    [`api_add_downloads_derives_base_and_name_and_asks`](../../tests/browser/browser_vimma_agent_apis_try.ts),
    [`api_add_refuses_a_local_base_and_a_taken_name_without_asking`](../../tests/browser/browser_vimma_agent_apis_try.ts),
    [`base comes from the first public https server, or from the description's own origin`](../../packages/vimma-core/test/api-propose.test.ts),
    [`an_error_in_one_file_leaves_the_other_services_in_force`](../../tests/browser/browser_vimma_agent_apis_folder.ts),
    [`apis_toml_is_not_read`](../../tests/browser/browser_vimma_agent_apis_folder.ts),
    [`d_in_the_list_asks_and_y_removes_the_file_and_forgets_its_token`](../../tests/browser/browser_vimma_agent_apis_folder.ts),
    [`api_remove_and_restore_move_the_file_and_its_description`](../../tests/browser/browser_vimma_agent_apis_folder.ts),
    [`a_new_file_vimma_did_not_write_is_said_once`](../../tests/browser/browser_vimma_agent_apis_folder.ts),
    [`a_poll_during_vimmas_write_says_only_a_file_vimma_did_not_write`](../../tests/browser/browser_vimma_agent_apis_folder.ts),
    [`a_poll_in_flight_says_nothing_of_vimmas_own_writes`](../../tests/browser/browser_vimma_agent_apis_folder.ts),
    [`a_file_vimma_wrote_and_that_went_meanwhile_is_not_left_seen`](../../tests/browser/browser_vimma_agent_apis_folder.ts),
    [`a_poll_during_the_move_does_not_say_the_renamed_file`](../../tests/browser/browser_vimma_agent_apis_rename.ts),
    [`a_file_that_takes_the_new_name_during_the_rename_is_said`](../../tests/browser/browser_vimma_agent_apis_rename.ts)
- F11. A kept recorded service ([recorded-apis](../specs/recorded-apis.md) behaviour 21,
  decision 10; 23-recorded-apis.md) is two files in `apis/`, `<name>.toml` and
  `<name>.recorded.json` (its shapes and the date of the recording), each mode 0600 and written
  through F1's writer, **only** after the user's `k` to a proposal of the service, `:api keep <name>` of a proposal or a widening the user tried, Enter in the picker of its seen list, or `y` to the diff of a new recording of it (RA13, which may also remove ids from `only`); `:api set` changes its `.toml` as F10 allows, and the user's `y` or `n` to the sign-in question of M87 writes its `shared_sign_in` line, a boolean Vimma chooses the text of. No agent text reaches them but `purpose` and the ids of approved
  operations; the shapes are Vimma's own, from the traffic. A file with `source = "recorded"`
  **must not** hold `spec`, `base`, `auth`, `token_header`, `token_query` or a `[headers]`
  table, and `site` takes the place of `base`. Its `write_allowance` is F10's key, with the same default and the
  same command (M89). A keep writes `write = true` when a kept operation is a write, which the proposal's question listed by id or the user marked in the picker and left unlabelled, and no `proposed` line; the picker's keep writes `read_ops`, only the kept ids the user labelled with `r`, and `r` on a proposal's question writes only the searches sent by `POST` that Vimma picked and the question named (RA19), and only those `read_ops` makes reads (RA8), and the one other edit of `read_ops` Vimma makes is the user's `y` to a new recording's diff, which only removes the labels of operations changed, gone or new (RA13; [`Vimma narrows a recorded file's read_ops and never widens it`](../../packages/vimma-core/test/apis-file.test.ts)), so a DELETE, PUT or PATCH, a GraphQL mutation or subscription and a hash-only GraphQL operation are never written there; no agent command reaches the picker, within what `:control on` grants (S13); a kept widening sets it only when it adds a write to an `only` that held none (RA8, M89). A file that carries `proposed = true` by a hand edit is held as F10 says, so `write on` is refused. `shared_sign_in` (M87) is a key of such a file **only**, `true` or `false`, set by that question's answer, by `:api set <name> shared_sign_in on|off` or by an edit of the file; no agent command reaches the first two. The parser reads it as `true`, `false` or absent, each told apart, and refuses it in a published service's file ([`shared_sign_in is true, false or absent in a recorded file`](../../packages/vimma-core/test/apis-file.test.ts), [`it is an error in a published file and when it is not a boolean`](../../packages/vimma-core/test/apis-file.test.ts)). The description's name does not end in `.toml`,
  so the folder's reader (F10) never takes it for a service, and it is read only for the file `<name>.toml` with `source = "recorded"`, in place of a `spec` (an exception to F10's rule on other files).
  A keep writes the description first and the service file after it, each never over a file, and
  takes the description back when the service file cannot be written; `:api remove` moves both
  aside and `:api restore` brings both back. A file whose `site` is not a registrable domain by
  the public suffix list (a suffix such as `github.io`) is out of force, since every site under it
  would be one of its own hosts. A description that is a link is not read. A recorded service's
  file is read in every build, by the reader that reads a published one's, with no option that
  turns it off:
  [`a recorded file is read in every build: no option or switch turns it off`](../../packages/vimma-core/test/apis-file.test.ts),
  [`k_keeps_both_files_and_turns_the_listed_writes_on`](../../tests/browser/browser_vimma_api_record_propose.ts),
  [`k_on_reads_only_keeps_write_off`](../../tests/browser/browser_vimma_api_record_propose.ts),
  [`t_tries_and_api_keep_writes_what_k_would_have`](../../tests/browser/browser_vimma_api_record_propose.ts),
  [`a_kept_widening_turns_writes_on_only_when_only_held_none`](../../tests/browser/browser_vimma_api_record_propose.ts),
  [`the_seen_list_in_api_and_remove_and_restore`](../../tests/browser/browser_vimma_api_record_propose.ts),
  [`a_site_that_is_a_public_suffix_is_out_of_force`](../../tests/browser/browser_vimma_api_record_propose.ts),
  [`enter_keeps_the_marked_and_a_relabelled_operation_runs_as_a_read`](../../tests/browser/browser_vimma_api_record_picker.ts),
  [`a_kept_unlabelled_write_turns_writes_on`](../../tests/browser/browser_vimma_api_record_picker.ts).
  The picker's Enter, the diff's `y` and the sign-in question's answer:
  [`a_new_recording_shows_its_diff_and_replaces_only_on_yes`](../../tests/browser/browser_vimma_api_record_stale.ts),
  [`a_yes_after_the_file_changed_replaces_nothing`](../../tests/browser/browser_vimma_api_record_stale.ts),
  [`y_lets_every_conversation_use_the_agent_workspaces_sign_in`](../../tests/browser/browser_vimma_api_record_signin.ts),
  [`n_keeps_each_conversation_to_its_own_sign_in`](../../tests/browser/browser_vimma_api_record_signin.ts),
  [`a_stop_writes_nothing_and_the_task_is_not_asked_again`](../../tests/browser/browser_vimma_api_record_signin.ts),
  [`a command writes shared_sign_in to a recorded file and nothing else`](../../packages/vimma-core/test/apis-file.test.ts)
  A recorded service's file is to hold two tables of the values a recording kept (RA15 and
  RA16 of [23-recorded-apis.md](23-recorded-apis.md); spec behaviour 59, decision 40):
  `[headers]`, F10's table, with at most 8 names, and `[defaults]`, a table of such a file
  **only**, with at most 16 names whose values are a string of 1 to 256 printable ASCII
  characters, an integer or a boolean. **Only** a keep, the user's `y` to a new recording's
  diff and the user's own edit write a line of them, through F1's writer; no agent
  command, proposal, agent text or page does, and a `y` to a diff removes no line and
  writes none past a table's cap. The
  reader **must** refuse in `[headers]` what F10 refuses there (a name the browser sets,
  `Authorization`, `Cookie`, `Proxy-Authorization`, a name that reads as a credential's),
  and in `[defaults]` a name that reads as a credential's by the same words and a
  method-override name. A keep writes only values that passed RA15's filter, which keeps
  no name this reader refuses; a line written by hand is held to the reader's rules alone. A change of either table ends every
  standing allowance of the service (M89).
  The reader and a keep's writing are built:
  [`a recorded file reads [headers] and [defaults], each value in its own type`](../../packages/vimma-core/test/apis-file.test.ts),
  [`[defaults] refuses a credential's name, a method override, and a value of another kind`](../../packages/vimma-core/test/apis-file.test.ts),
  [`[headers] of a recorded file is held to a published one's rules`](../../packages/vimma-core/test/apis-file.test.ts),
  [`[defaults] is a recorded service's table, and an error on a published one`](../../packages/vimma-core/test/apis-file.test.ts),
  [`the file holds them as [headers] and [defaults], and reads back as written`](../../packages/vimma-core/test/recorded-propose.test.ts),
  [`k_writes_the_values_the_question_showed_and_the_description_none`](../../tests/browser/browser_vimma_api_record_keep.ts).
  The diff's `y` is built too: it writes, in the same edit as the narrowing of `only` and
  `read_ops`, each value its question listed, a line the table has rewritten in place with its
  comment and a new one after the table's last line or in a table added at the file's end, and
  only in a recorded service's file; it removes no line, refuses a table written inline, and
  writes nothing when the result would not read as the service, a table past its cap included:
  [`the y to a new recording's diff writes the kept values it listed, line by line`](../../packages/vimma-core/test/apis-file.test.ts),
  [`a_new_recordings_diff_shows_its_values_and_a_yes_writes_them`](../../tests/browser/browser_vimma_api_record_stale.ts).
- F12. The caps of recordings and recorded services (spec:
  [recorded-apis](../specs/recorded-apis.md), behaviours 33 to 35) are four integer keys of
  `[mcp]`: `record_max_minutes` (1 to 120, default 30), `record_max_requests` (10 to 5,000,
  default 1,000), `recorded_reads_per_day` (1 to 5,000, default 1,000) and
  `recorded_writes_per_day` (0 to 1,000, default 200). A value outside its bounds or not an
  integer (a float, `inf`, a string, a boolean) is an error, so F2 keeps the config last loaded
  in force. **No value turns a cap off**: every lower bound leaves a cap on, and `0` writes a day,
  the one cap that may be 0, lets no recorded service write at all. A changed value applies at
  the next read of the file; a recording **must** keep the caps it started with.
  `defaults.toml` and the `:config` template list the four with their defaults and bounds.
  Accepted risk, as F2 says for
  every newer key: an older build without these keys drops them with a warning; it has no
  recorded services either, so nothing goes uncapped.
  [`the defaults: 30 minutes, 1,000 requests, 1,000 reads and 200 writes a day`](../../packages/vimma-core/test/config-recorded-caps.test.ts),
  [`each key takes its own bounds and no more`](../../packages/vimma-core/test/config-recorded-caps.test.ts),
  [`each key is an integer: a float, a string or a boolean is an error`](../../packages/vimma-core/test/config-recorded-caps.test.ts),
  [`no value turns a cap off: -1 and inf are errors, and 0 is a cap only for writes`](../../packages/vimma-core/test/config-recorded-caps.test.ts),
  [`an error in a cap keeps the config last loaded in force, as for every [mcp] key`](../../packages/vimma-core/test/config-recorded-caps.test.ts),
  [`defaults.toml and the :config template list the four keys with their defaults and bounds`](../../packages/vimma-core/test/config-recorded-caps.test.ts)
- F13. The keys `manager` (1 to 128 characters, default `"auto"`) and `fill_command` (0 to 128
  characters, default empty) of `[passwords]`, and each key of `[addons.keys]` (an add-on id,
  or an id and one of its commands after the first `/`, each at most 128 characters, with no
  control character), **must** be checked strings, fixed when the file loads; a value of
  another type, length or form is an error at its key (F2), and an `[addons.keys]` value is
  checked as a `[keys]` binding is. They only name an add-on and, optionally, one of the
  commands its own manifest declares, both looked up among the installed add-ons when the key
  is pressed, so an entry for an add-on that is not installed loads and says so when pressed:
  Vimma **never** runs the name as a command of the system or evaluates it (F3), and no key
  typed later, page or agent supplies or changes it (A4). An `[addons.keys]` binding on a key
  that `[keys]`, `[modal]` or a default already binds, or on the prefix or the leader alone, is
  refused with a message that names both and shows with the file's errors; that binding is
  dropped and the rest of the file loads (spec [keyboard-logins](../specs/keyboard-logins.md),
  behaviours 2, 7 and 12, decision 10).
  `[passwords] manager` and `fill_command` refuse the characters an add-on target may not hold
  (controls, line and paragraph separators, format and bidi characters, lone surrogates), as
  `[addons.keys]` does, since either can name an add-on in a notice. `defaults.toml` and the
  `:config` template list both, and show `[addons.keys]` as a commented example only, so no
  default binds a key to an add-on.
  `[passwords] manager` and `fill_command`:
  [`manager defaults to auto and fill_command to empty`](../../packages/vimma-core/test/config-passwords.test.ts),
  [`a manager that is not a string is a config error`](../../packages/vimma-core/test/config-passwords.test.ts),
  [`manager is 1 to 128 characters and fill_command 0 to 128`](../../packages/vimma-core/test/config-passwords.test.ts),
  [`a control character in either is a config error`](../../packages/vimma-core/test/config-passwords.test.ts),
  [`an invisible or bidi character in either is a config error, as in [addons.keys]`](../../packages/vimma-core/test/config-passwords.test.ts),
  [`defaults.toml lists them under [passwords] with their defaults`](../../packages/vimma-core/test/config-passwords.test.ts).
  `[addons.keys]`:
  [`[addons.keys] binds addons.run with the id and command`](../../packages/vimma-core/test/keymap.test.ts),
  [`a key parseAddonTarget refuses (%j) is an error at the key`](../../packages/vimma-core/test/keymap.test.ts),
  [`a value that is not a key string or a list of them is an error at the key`](../../packages/vimma-core/test/keymap.test.ts),
  [`a bad key notation is an error at its binding`](../../packages/vimma-core/test/keymap.test.ts),
  [`an [addons.keys] key that another binding has is refused, naming both`](../../packages/vimma-core/test/keymap.test.ts),
  [`a binding a default modal key has, or one [firefox] enable gives back, is refused`](../../packages/vimma-core/test/keymap.test.ts),
  [`the prefix or the leader written alone is refused: it would wait out the timeout`](../../packages/vimma-core/test/keymap.test.ts),
  [`a key parseAddonTarget refuses is an error at its line, and the file is not applied`](../../packages/vimma-core/test/config-addons-keys.test.ts),
  [`a key already bound is named with the binding at its line, and the rest applies`](../../packages/vimma-core/test/config-addons-keys.test.ts),
  [`defaults.toml and the :config template show [addons.keys] as a commented example`](../../packages/vimma-core/test/config-addons-keys.test.ts).
- F14. A `:` binding in `[modal.<mode>]` may run a chain of commands separated by a spaced `|`
  (spec: [command-chains](../specs/command-chains.md), behaviours 1 to 12). The whole chain
  **must** be parsed when the file loads, every step as a typed command line is (and again when
  the key is pressed, with the commands of features whose pref is off left out), and a step that
  does not parse, an empty step or a chain of more than 16 steps is an error at the binding's
  path (F2), so nothing in a bound chain runs before every step is known. The steps run one
  after the other through the same runners as typed commands, with the user's own reach and no
  more: a chain is no new action, and **never** feeds a key or text to a step, so a `y/N`
  question, a prompt or a picker that a step opens is the user's to answer. Such a step, a
  step marked in the command table as one that may ask after it returns (`:restart`,
  `:bookmark`, `:bookmarks`, `:bookmarkopen`, `:bookmarktab`, `:drop` with a title, `:addon`,
  `:addoncommands`, `:login`, `:api`, `:agent`, `:firefox`), a step that starts hints, a find,
  printing or saving the page, and a step that fails each end the chain, so no step runs
  behind an open question (decisions 9, 14 to 16). `vimma_keys` keeps refusing every key bound to a command line,
  chained or not: it reads Vimma's default keymap, never the user's, and refuses
  `cmdline.run` and `command.open` (M16 and M17 in
  [12-agents-mcp](12-agents-mcp.md); spec [mcp-drive](../specs/mcp-drive.md) D9).
  [`every step is parsed before the chain is returned, and an error names its step`](../../packages/vimma-core/test/command-chains.test.ts),
  [`an empty step is an error`](../../packages/vimma-core/test/command-chains.test.ts),
  [`a chain of 16 steps parses and one of 17 is refused`](../../packages/vimma-core/test/command-chains.test.ts),
  [`a bad step in a binding is a KeymapError at the binding's path with a suggestion`](../../packages/vimma-core/test/command-chains.test.ts),
  [`the command table marks the commands that end a chain, and drop only with a title`](../../packages/vimma-core/test/command-chains.test.ts),
  [`vimma_keys refuses a key the user bound to a chain, and the default keymap binds none`](../../packages/vimma-core/test/command-chains.test.ts),
  [`a_chain_with_a_bad_step_in_config_toml_is_a_config_error`](../../tests/browser/browser_vimma_command_chains.ts),
  [`a_step_that_asks_a_question_ends_the_chain_and_no_later_step_runs`](../../tests/browser/browser_vimma_command_chains.ts),
  [`a_chain_does_not_answer_a_question`](../../tests/browser/browser_vimma_command_chains.ts),
  [`a_failed_step_ends_the_chain_and_the_notice_names_it`](../../tests/browser/browser_vimma_command_chains.ts).
- F15. `[commands]` names a command line (spec: [command-chains](../specs/command-chains.md),
  behaviours 13 to 19). A name **must** be 1 to 32 characters, a lower-case letter followed by
  lower-case letters, digits and `_`, and **must not** be one of Vimma's commands, their aliases
  or an action's name, hidden ones included. A bad name is an error at its key (F2); a name
  that clashes is a warning at its key, and only that name is left out, so a command a newer
  Vimma adds never costs the user the rest of the file. A built-in
  command's name or alias resolves before any name of the file's, and its abbreviations before
  any abbreviation of the file's names, so the file **never** changes what a built-in command
  typed in full runs; only a name of the file's typed in full may take a built-in abbreviation's
  place. Each value is parsed whole when the file
  loads, under F14's rules, and a step that names one of the file's names is an error, so a name
  **never** runs another, and a line or binding **must not** run more than 16 commands in all,
  each name counted as its steps, so one key starts at most 16 commands. A name takes no
  argument. The names travel with the keymap they were loaded with, so a file that fails keeps
  the names last loaded with the rest of that config, and a clash that a later Vimma brings
  drops only the clashing name, and any `:` binding or `[commands]` line with a step that ran
  it by its full name or a short form, so an old key never starts a built-in the user did not bind. No page, agent tool or agent-role control command defines
  or reaches them; the full role's `send-keys` types into the command line as the user does,
  within what `:control on` grants ([01-control-socket](01-control-socket.md)); F1's writers do not write
  `[commands]`, and `vimma_keys` reads Vimma's default keymap, which has none (F14).
  [`a name equal to a command, an alias or an action name is skipped with a warning`](../../packages/vimma-core/test/named-commands.test.ts),
  [`a name with an upper-case letter, a leading digit or 33 characters is a config error`](../../packages/vimma-core/test/named-commands.test.ts),
  [`a built-in abbreviation wins over a user command's prefix`](../../packages/vimma-core/test/named-commands.test.ts),
  [`a user command that names a user command is a config error`](../../packages/vimma-core/test/named-commands.test.ts),
  [`a user command's bad step is a config error at its key`](../../packages/vimma-core/test/named-commands.test.ts),
  [`a line runs at most 16 commands, counting each named command's steps`](../../packages/vimma-core/test/named-commands.test.ts),
  [`without the table the name is not a command, and a reload replaces the names`](../../packages/vimma-core/test/named-commands.test.ts),
  [`vimma_keys refuses a key bound to a named command, and never reads [commands]`](../../packages/vimma-core/test/named-commands.test.ts),
  [`is skipped with a warning at its own file and line`](../../packages/vimma-core/test/config-imports.test.ts),
  [`a_clashing_name_is_skipped_and_a_nested_name_is_a_config_error`](../../tests/browser/browser_vimma_command_chains.ts).
- F16. config.toml's `import` line (spec: [config-imports](../specs/config-imports.md)) names
  other files, which Vimma reads as parts of the same config, with the same trust: the user names
  each one in config.toml or in a file it imports. An imported file **may** set every table
  config.toml can, `[mcp]`, `[agent]`, `[passwords]`, `[updates]` and `[bookmarks] bookmarklets`
  included (decision 22), and is validated on the merge as config.toml is (F2); nothing in it is
  executed (F3). It **must not** hold `[[routes]]`, `[routing]` or a `[bookmarks.<name>]` table,
  which Vimma writes (F4, F7); each is an error at its line.
  - **Read as config.toml is.** Each file is read under F5's rules (a regular file, at most
    1 MiB, strict UTF-8; a FIFO or device is never opened), at most 16 of them and 1 MiB for all
    of them with config.toml. Paths start with `/`, `~`, `$HOME` or `$XDG_CONFIG_HOME`, or are
    relative to the importing file's path as named; no other variable or pattern is expanded,
    so a path names exactly one file. A file may be outside the config folder and links are
    followed, because config.toml and its neighbours may already be links (decision 9). Cycles
    are errors that name the chain, and the 16-file cap stops one made of differently named
    links. Accepted risk, as in F5, now for any named path: a file swapped between the stat and
    the read, or a path on a network mount that hangs, can block IOUtils' background queue; only
    someone who can write config.toml or a file it names can cause it.
  - **No silent loss of a restriction.** An error in any file refuses the whole config and keeps
    the last good one (decision 13). A path without `?` **must** exist: a missing, unreadable or
    wrong required file refuses the config (decision 10). Restrictions (`[updates] check =
false`, `[mcp]`, `[agent]`) belong in config.toml or a required file, never in a `?`
    optional file, whose absence is silent by design. A near miss of `import` (`imports`,
    `Import`) is an error, never a skipped key, and its files are never read (decision 23).
    The update opt-out is read from each file's raw text and fails closed across files: when a
    file is not read, does not parse, or a path was never followed, the files never turn checks
    on (behaviour 22).
  - **Merge order.** A file's imports come first, in the order listed, then the file itself, so
    config.toml has the last word, and a later file wins over an earlier one. Tables merge key by
    key; every other value, lists included, replaces the earlier one whole. The files are merged
    before validation, so a value config.toml sets replaces an imported file's value, valid or
    not, and that file's error at that key is never shown (behaviours 10, 14). A file named a
    second time takes part once, at its first place, and the later line gets a warning
    (decision 24): a later line can never silently move which file wins a key.
  - **Where errors show.** Errors and warnings from any file name that file and its line, and
    show only in the browser's own UI: the status bar, the agent chat window's notice that no
    model is set up, about:vimma and about:vimma-setup, and the Browser Console. None reaches
    an agent's tools, the control socket's agent role or web content, so a file that is not
    Vimma config (a wrong path) is shown only to the user, by parse position, key names and
    value types. The redacted report (`:bug`, [22](22-bug-report.md)) names an imported file by its name alone, in its errors and in its list of files, because `redactReport` hides only paths under the home folder and a folder elsewhere can name the user or their employer.
  - **Writers.** Vimma writes the files F1 lists and no other, never an imported file and never
    an `import` line: no page, control-socket command or MCP tool can name a file to import. Each
    writer judges config.toml's text with the imported files as the last read found them (the
    cached reads, never a new read inside the edit), checks that the merged config loads before
    and after its edit, and refuses an edit while the import line names a file the last read did
    not (`the files config.toml imports changed since the last read; try again`). A change to a
    list whose value in force comes from an imported file, `[[agent.providers]]` or
    `[sites."<host>"] unbind`, writes nothing and gives the file and the lines to change there by
    hand, with a URL's user part hidden (behaviour 25). Vimma checks no file mode or owner of an
    imported file, as for config.toml, and creates none.
  - **Older builds** skip `import` with a warning and apply the rest of config.toml: F2's
    accepted risk for a key a newer build added. The guide tells users to keep restrictions in
    config.toml itself while machines run older versions.
    [`an import line merges the named files, config.toml last`](../../packages/vimma-core/test/config-imports.test.ts),
    [`import inside a table is an error at its line, never skipped`](../../packages/vimma-core/test/config-imports.test.ts),
    [`a near miss of import is an error, never a skipped key, and checks stay off`](../../packages/vimma-core/test/config-imports.test.ts),
    [`paths: absolute, ~, $HOME, $XDG_CONFIG_HOME and relative to the importing file`](../../packages/vimma-core/test/config-imports.test.ts),
    [`a missing file is an error, and a ? file is left out silently`](../../packages/vimma-core/test/config-imports.test.ts),
    [`a cycle is an error that names the chain`](../../packages/vimma-core/test/config-imports.test.ts),
    [`a file imported twice takes part once, with a warning`](../../packages/vimma-core/test/config-imports.test.ts),
    [`more than 16 files in all is refused at the line that names the 17th`](../../packages/vimma-core/test/config-imports.test.ts),
    [`more than 1 MiB in total is refused`](../../packages/vimma-core/test/config-imports.test.ts),
    [`routes, routing and inline bookmarks in an imported file are errors`](../../packages/vimma-core/test/config-imports.test.ts),
    [`an unknown key in an imported [updates] refuses the config`](../../packages/vimma-core/test/config-imports.test.ts),
    [`the update opt-out across files never turns checks on when a file is unreadable`](../../packages/vimma-core/test/config-imports.test.ts),
    [`merging never throws, on any texts`](../../packages/vimma-core/test/fuzz/config.fuzz.test.ts),
    [`an accepted merge holds only what the schema allows`](../../packages/vimma-core/test/fuzz/config.fuzz.test.ts),
    [`an import line that names a file the last read did not is refused, never read here`](../../packages/vimma-core/test/config-import-writes.test.ts),
    [`an error in an imported file refuses the edit and names that file`](../../packages/vimma-core/test/config-import-writes.test.ts),
    [`a provider list an imported file holds is refused, with the file and the lines`](../../packages/vimma-core/test/config-import-writes.test.ts),
    [`adding to a list an imported file holds is refused, with the file and the line`](../../packages/vimma-core/test/config-import-writes.test.ts),
    [`a URL's user and password are not shown in the lines`](../../packages/vimma-core/test/config-import-writes.test.ts),
    [`an_unreadable_imported_file_is_an_error_and_holds_update_checks`](../../tests/browser/browser_vimma_config_imports.ts),
    [`an_error_in_an_imported_file_keeps_the_whole_config_and_names_the_file`](../../tests/browser/browser_vimma_config_imports.ts),
    [`a_near_miss_of_import_is_an_error_and_its_files_are_not_read`](../../tests/browser/browser_vimma_config_imports.ts),
    [`a_missing_required_file_never_turns_update_checks_on`](../../tests/browser/browser_vimma_config_imports.ts),
    [`a_fifo_named_by_import_is_not_read`](../../tests/browser/browser_vimma_config_imports.ts),
    [`the_setup_writes_config_toml_and_the_value_is_in_force`](../../tests/browser/browser_vimma_config_imports.ts),
    [`a_list_from_an_imported_file_is_refused_with_the_file_and_lines`](../../tests/browser/browser_vimma_config_imports.ts),
    [`route_add_and_the_bookmarks_write_back_never_write_an_imported_file`](../../tests/browser/browser_vimma_config_imports.ts),
    [`a_bookmarks_write_back_that_would_break_the_merged_config_writes_nothing`](../../tests/browser/browser_vimma_config_imports.ts),
    [`about_vimma_lists_the_files_in_order`](../../tests/browser/browser_vimma_config_imports.ts)
- F17. `[mcp] sites` (spec: [agent-browser-parity](../specs/agent-browser-parity.md) P24) is a
  list of host names whose sites start every agent task's sites, so the question for a site the
  task has not used (12-agents-mcp.md M95) is not asked there; it removes that question only and
  gives no grant (M107). It is a key Vimma never writes: no setup step, command or agent
  writes it, so only the user's edit of config.toml or of a file it imports lists a site. A
  value that is not a list of strings is an error (F2). An entry that is not a bare host name as
  written (a wildcard, a scheme or path, a port, a user name, a `%`, a leading or trailing dot,
  an empty label, whitespace, a control character, or a name the URL parser would rewrite, label
  by label) **must** be left out with a warning that quotes it with quotes, marks and invisible
  characters escaped, since a list that grants less
  than written is safe and one typo should not undo the rest of the file; the entries kept are
  lower case and in ASCII (punycode) form. Accepted risk, as F2 says for every newer key: an
  older build without the key drops it with a warning, and then asks for every new site, which
  only asks more.
  [`an entry that is not a host name is reported and left out; the rest apply`](../../packages/vimma-core/test/config-mcp-sites.test.ts),
  [`a value that is not a list of strings is an error, and the file is not applied`](../../packages/vimma-core/test/config-mcp-sites.test.ts),
  [`none by default, and the reference file shows the key`](../../packages/vimma-core/test/config-mcp-sites.test.ts)
- F18. A `[[tab_rules]]` rule's `prefix`, `suffix` and `label` (spec:
  [tab-colors](../specs/tab-colors.md), behaviours 16 to 24) are text from the user's own file
  drawn beside or in place of a page's title, in Vimma's tab lists only. The text **must** be
  cleaned as a rename is (format and direction-changing characters removed, control characters
  and runs of spaces as one space), so that it cannot be invisible or reorder the entries beside
  it, and a text that is empty after cleaning or longer than 100 grapheme clusters is left out
  with a warning (F2). The name **must** stay display only: it never changes the page's
  `document.title`, Firefox's tab label, history, bookmarks or the session, nor the `title` the
  control socket and the agent tools report, so that an agent or a script reads what the page
  set; and it never changes the status bar's address segment, the origin indicator while the
  toolbar is hidden (06-chrome-ui-rendering.md). Accepted risk: the page's title is drawn as
  before, joined to the rule's text without isolation, so a title that ends in an unclosed
  direction override can reverse a `suffix` in that tab's own entry; only a page the rule
  already matches can do it, and no other entry or the address segment is affected.
  [`a rule's text is cleaned as a rename, and a prefix keeps its last space`](../../packages/vimma-core/test/tab-rules-names.test.ts),
  [`a rule with label and prefix, an empty label and a rule with nothing to set are errors`](../../packages/vimma-core/test/tab-rules-names.test.ts),
  [`the status bar's address segment is the same with and without a naming rule`](../../packages/vimma-core/test/tab-rules-names.test.ts),
  [`document_title_and_the_control_sockets_title_are_the_pages_own`](../../tests/browser/browser_vimma_tab_rules_names.ts)
