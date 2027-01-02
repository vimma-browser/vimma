## 7. Omarchy hook and the `vimma-open` launcher

The hook (`omarchy/vimma-theme-reload.sh`) runs when you change your Omarchy theme. Vimma
writes it into `~/.config/omarchy/hooks/theme-set.d/`. `vimma-open` (`tools/package/`) is the
desktop entry's launcher (`Exec=/usr/lib/vimma/vimma-open %u`, `/opt/vimma/vimma-open %u` in
the PKGBUILD: by its installed path; on macOS `Vimma.app/Contents/Resources/vimma-open`, which
the Homebrew cask links onto `PATH`) and the command `BROWSER=vimma-open` runs: it names the
programs that opened a link, nearest first, for routing (spec
[app-routes](../specs/app-routes.md), decisions 6 to 10), and hands the link to `vimma` in its
own session.

**Reach:** the hook gets the theme name, which comes from a theme anyone can publish.
`vimma-open` gets a URL and its arguments from any local program, reads `/proc` (on macOS,
asks `ps` about each parent process in turn) for the names of its parent processes, and reads
`TERM_PROGRAM`, which any program can set.

- O1. The hook **must** only ask running Vimmas to reload their theme (D-Bus, else
  `vimma-ctl reload-theme`) and **never** start a Vimma.
  [`asks every running Vimma, over Firefox's D-Bus remoting, to reload its theme`](../../tools/omarchy/test/theme-hook.test.ts),
  [`never starts Vimma: with none running it does nothing and says nothing`](../../tools/omarchy/test/theme-hook.test.ts)
- O2. The hook **never** passes its arguments (the theme name) on to Vimma or `vimma-ctl`.
  [`never passes its arguments on: a hostile theme name changes nothing`](../../tools/omarchy/test/theme-hook.test.ts)
- O3. `-vimma-reload-theme` **must** open no window or tab.
  [`test_remote_reload_theme`](../../tests/browser/browser_vimma_omarchy_hook.ts)
- O4. Vimma **must** write the hook only where none is, or over its own unedited copy; an edited
  copy is yours and never touched. [`test_installer`](../../tests/browser/browser_vimma_omarchy_hook.ts)
- O5. `vimma-open` **never** passes a single argument that starts with `-`, so a crafted link
  cannot become a browser flag (`-profile`, `--remote-debugging-port`).
  [`refuses a single argument that is a flag: %u must never smuggle one in`](../../tools/package/test/vimma-open.test.ts)
- O6. The names **must** be at most eight lower-case tokens of at most 64 characters each,
  separated by commas (the seven nearest and the farthest); a name that is not a token is
  passed over, never passed on, so a child that renames itself cannot hide an agent CLI's name
  above it (R8), and an inherited `VIMMA_FROM` is **never** passed on. `TERM_PROGRAM` is added
  only when the walk could not see the terminal (it passed a name that is not a token, or hit
  the 32-step limit), so a job an agent CLI left behind, reparented to pid 1, does not take the
  terminal's name. On macOS, where `ps` prints a name as it is, a newline included, each step
  asks `ps` about that one process, whose first line holds its real parent, so a name with a
  newline is passed over and can neither forge a parent nor hide a name above it.
  [`never passes a name that is not a simple token, and keeps the names before it`](../../tools/package/test/vimma-open.test.ts),
  [`refuses a name with a newline in it`](../../tools/package/test/vimma-open.test.ts),
  [`never passes a VIMMA_FROM it did not set`](../../tools/package/test/vimma-open.test.ts),
  [`keeps the seven nearest names and the farthest past eight`](../../tools/package/test/vimma-open.test.ts),
  [`a_detached_child_under_an_agent_cli_gets_no_TERM_PROGRAM_name`](../../tools/package/test/vimma-open.test.ts),
  [`stops at the compositor without naming it`](../../tools/package/test/vimma-open.test.ts),
  [`a name that is not a token never hides the names beyond it`](../../tools/package/test/vimma-open.test.ts),
  [`a name with a newline cannot forge an ancestor's line and hide an agent CLI's name`](../../tools/package/test/vimma-open.test.ts),
  [`a name with a newline cannot forge a parent that is not on the chain`](../../tools/package/test/vimma-open.test.ts),
  [`asks ps about each process on the chain, one at a time`](../../tools/package/test/vimma-open.test.ts)
- O7. A theme's `colors.toml` (anyone can publish a theme) **must** give only `#rrggbb` colours
  and one CSS rule, and be read in bounded time however deep or large it is. config.toml's
  `[theme] font_size` reaches the sheet only as `--vimma-font-scale`, a decimal factor between
  9/13 and 32/13 that core computes from an integer, never as text from the file
  ([ui-font-size](../specs/ui-font-size.md), decision 7). `[theme] hint_font_size` reaches it the
  same way, as `--vimma-hint-font-scale`, a decimal between 9/13 and 32/11. `[theme.colors]`
  `hint_background`, `hint_text` and `hint_typed` reach it only as `#rrggbb`: core checks each
  again before it becomes a token, and `tokensToCss` accepts nothing else for a colour token.
  [`parseOmarchyColors never throws; a palette has every key, as #rrggbb or a mode`](../../packages/vimma-core/test/fuzz/theme.fuzz.test.ts),
  [`any theme file, any accepted font and font size, any hint colours give CSS that tokensToCss accepts`](../../packages/vimma-core/test/fuzz/theme.fuzz.test.ts),
  [`an invalid %s is an error and keeps the theme's colours`](../../packages/vimma-core/test/theme.test.ts),
  [`tokensToCss takes --vimma-hint-typed-fg only as #rrggbb`](../../packages/vimma-core/test/theme.test.ts),
  [`tokensToCss refuses a --vimma-font-scale that is not a bounded decimal`](../../packages/vimma-core/test/theme.test.ts),
  [`tokensToCss refuses a --vimma-hint-font-scale that is not a bounded decimal`](../../packages/vimma-core/test/theme.test.ts),
  [`a hostile theme file is read in bounded time: deep, huge, many keys`](../../packages/vimma-core/test/fuzz/theme.fuzz.test.ts)
- O8. `--from` **must** take exactly one app token and one URL that does not start with `-`
  (else exit 64): it names a program, never a workspace, so the choice stays with config.toml.
  [`--from refuses a name that is not a token`](../../tools/package/test/vimma-open.test.ts),
  [`--from refuses a URL that is a flag`](../../tools/package/test/vimma-open.test.ts),
  [`--from names the app and skips the walk`](../../tools/package/test/vimma-open.test.ts)
- O9. `vimma-open` **never** runs a command of a multiplexer it passes (`tmux`, `herdr`,
  `zellij`): asking a server for its client would run your tmux hooks on every link, and could
  name the wrong terminal. Its server ends the list instead.
  [`never runs tmux or herdr`](../../tools/package/test/vimma-open.test.ts),
  [`a daemonised tmux server ends the list at tmux, whatever its clients`](../../tools/package/test/vimma-open.test.ts)

- O10. Settings' Make default button **must** register only the package's own desktop entry,
  never a command another program chose. On Linux, BrowserGlue's `browser-before-ui-startup`
  category runs `services/AppLauncher.sys.mts` (before the command line runs, so before Firefox
  handles `vimma -setDefaultBrowser`, and before the first window), which starts Firefox's shell
  service with `MOZ_APP_LAUNCHER` set to the `vimma-open` next to the binary, replacing any value
  inherited from the caller, and then
  sets it to empty, so no program Vimma starts inherits it (a Firefox started from one would take
  `vimma-open` as itself, bug 1494436). An AppImage, known by its own `is-packaged-app` marker
  and never by the caller's `APPDIR`, keeps `AppRun`'s value (the `.AppImage`); without a
  `vimma-open` next to the binary (the tarball, a build from source) nothing is set. When something
  starts the shell service first (the profile service making a dedicated default profile on a
  first start), it has taken another command; Vimma reports that in
  the console, and Make default then asks GIO for the first desktop entry it lists whose `Exec` program is
  that `vimma-open` (usually the package's; a user entry in `~/.local/share/applications` that
  runs it, with any arguments, comes first, as for Firefox's own button, see §11) and sets it, for what Firefox's own button sets, or runs Firefox's method
  when there is none, under Flatpak, or when a policy forbids it. The default-browser check then also counts that
  entry when GIO names it for both http and https, by the same exact-path match, with a quoted
  or escaped program never matching. `vimma -setDefaultBrowser` is the same explicit request as
  the button and takes the same path, on time or late. A program that can write
  `~/.local/share/applications` or
  `mimeapps.list` can choose the default browser itself, so a desktop entry there that also runs
  `vimma-open` is outside this boundary (§11). On Omarchy, where GIO names Omarchy's router
  (`omarchy-browser.desktop`) as the http and https handler, Vimma also counts itself the
  default when the entry the router opens (the first installed one past it in the
  `mimeapps.list` files, as `omarchy-cmd-default-browser` reads them) runs exactly the absolute
  command the shell service took as Vimma's own, read line by line exactly as Omarchy's launcher
  reads it, so a relative or quoted command, or a line Omarchy skips, never matches. This
  changes only what Firefox's default-browser check reports (Settings, the startup prompt,
  messaging targeting), never which program opens a link, and nothing is read unless GIO names
  the router.
  [`test_omarchy_s_router_to_vimma_counts_as_default`](../../tests/browser/browser_vimma_app_launcher.ts),
  [`test_without_omarchy_s_router_nothing_is_read`](../../tests/browser/browser_vimma_app_launcher.ts),
  [`a quoted Exec never counts, since Omarchy's launcher cannot run it`](../../packages/vimma-core/test/default-browser.test.ts),
  [`matches the program by its exact absolute path, never by name or a relative one`](../../packages/vimma-core/test/default-browser.test.ts),
  [`test_the_shell_service_starts_with_the_launcher_next_to_the_binary`](../../tests/browser/browser_vimma_app_launcher.ts),
  [`test_an_inherited_value_never_picks_another_program`](../../tests/browser/browser_vimma_app_launcher.ts),
  [`test_an_inherited_appdir_never_keeps_another_program`](../../tests/browser/browser_vimma_app_launcher.ts),
  [`test_a_shell_service_already_running_is_reported_and_the_value_emptied`](../../tests/browser/browser_vimma_app_launcher.ts),
  [`test_startup_named_the_launcher_before_anything_else_started_the_service`](../../tests/browser/browser_vimma_app_launcher.ts),
  [`test_the_launcher_is_named_before_the_command_line_runs`](../../tests/browser/browser_vimma_app_launcher.ts),
  [`test_an_appimage_keeps_apprun_s_value`](../../tests/browser/browser_vimma_app_launcher.ts),
  [`test_make_default_sets_the_package_entry_after_a_late_start`](../../tests/browser/browser_vimma_app_launcher.ts),
  [`test_without_the_package_entry_make_default_keeps_firefox_s_way`](../../tests/browser/browser_vimma_app_launcher.ts),
  [`test_a_policy_against_make_default_is_left_to_firefox`](../../tests/browser/browser_vimma_app_launcher.ts),
  [`test_under_flatpak_make_default_is_left_to_firefox`](../../tests/browser/browser_vimma_app_launcher.ts),
  [`test_a_late_start_counts_the_package_entry_as_the_default`](../../tests/browser/browser_vimma_app_launcher.ts),
  [`never counts a quoted or escaped program, which it does not parse`](../../packages/vimma-core/test/default-browser.test.ts),
  [`names each package's installed vimma-open by its absolute path in the desktop entry`](../../tools/package/test/package.test.ts)
- O11. Besides Settings' button, the startup prompt and `vimma -setDefaultBrowser`, only the setup
  page's default browser step asks for Make default (spec [setup-v2](../specs/setup-v2.md),
  behaviour 22), and only through Firefox's shell service, so O10 and Firefox's own checks
  apply. It **never** asks where Settings would hide its button: a policy that forbids Make
  default (`DefaultBrowserSettingEnabled`), a locked `pref.general.disable_button.default_browser`,
  or Flatpak; and it asks nothing when Vimma already is the default. The page names only a
  choice index of the list the host sent it (`SetupHost.runAction`), and only the "make Vimma the
  default browser" choice, offered only when Make default may be asked, runs it. Only the setup
  page and the window script that registers it import the setup host, so no control, MCP or
  agent code calls it. The page acts on trusted keys and clicks only, and a full-control client's
  `vimma-ctl send-keys` presses trusted keys (through `nsITextInputProcessor`), so full control
  can press `enter` on the setup page as on any tab, the primary password dialog it opens
  included: it is within what `:control on` already grants (M22), as about:preferences is, and an agent connection has no `send-keys` and cannot open the page.
  [`set_default_browser_calls_the_shell_service`](../../tests/browser/browser_vimma_setup_moving_in.ts),
  [`set_default_browser_does_nothing_under_flatpak`](../../tests/browser/browser_vimma_setup_moving_in.ts),
  [`full_control_send_keys_reach_the_setup_page`](../../tests/browser/browser_vimma_setup_moving_in.ts),
  [`agent_role_cannot_open_setup`](../../tests/browser/browser_vimma_setup.ts),
  [`set_default_browser_respects_the_policy`](../../tests/browser/browser_vimma_setup_moving_in.ts),
  [`set_default_browser_respects_the_locked_button_pref`](../../tests/browser/browser_vimma_setup_moving_in.ts),
  [`set_default_browser_does_nothing_when_vimma_already_is`](../../tests/browser/browser_vimma_setup_moving_in.ts),
  [`asks for Make default and the import wizard only from the setup host`](../../tools/security/test/chrome-source.test.ts)
- O12. On macOS, `vimma-open` **never** sends an Apple Event. Run from the bundle with one URL
  (or `--from`), it starts Vimma through LaunchServices (`/usr/bin/open -a`) when `pgrep` finds
  no process of yours named `vimma`, with the URL as an argument and the names only in
  `--env VIMMA_FROM`, so that Vimma is launchd's child, not the caller's; when `pgrep` finds one,
  the bundle's own `vimma` gets the link (`nohup … &`), forwards it over Firefox's remote port
  and exits. A `VIMMA_FROM` inherited from the caller is unset first, since `open` passes its
  environment on (R7). The URL that is a flag is refused (O5) before any of this runs. The
  bundle's `vimma` starts a Vimma itself, as the caller's child, when what `pgrep` found does not
  take the link: a stub or another program named `vimma`, a development build, a Vimma on another
  profile, one quitting, or one a concurrent `vimma-open` has just started. So does a `vimma-open`
  outside a bundle (a build from source), and one given no argument or two or more, which runs
  `vimma` with them (`exec`) as `vimma` itself would run. A Vimma started so runs as you, as
  one you start from that terminal does; only the process tree differs.
  CI's macOS smoke ([tools/e2e/macos-app-routes.ts](../../tools/e2e/macos-app-routes.ts),
  `macos.yml`) runs the bundle's `vimma-open` under stub processes, with Vimma running and from
  a cold start, and checks that the started Vimma is launchd's child.
  [`hands a running Vimma the link through the bundle's vimma, and returns at once`](../../tools/package/test/vimma-open.test.ts),
  [`starts a Vimma that is not running through open -a, with the names in VIMMA_FROM`](../../tools/package/test/vimma-open.test.ts),
  [`with no names, open -a gets only the URL and never an inherited VIMMA_FROM`](../../tools/package/test/vimma-open.test.ts),
  [`--from names the app on macOS too, running and not`](../../tools/package/test/vimma-open.test.ts),
  [`refuses a URL that is a flag before it runs anything`](../../tools/package/test/vimma-open.test.ts),
  [`run vimma-open under a stub terminal and shell, farthest first`](../../tools/e2e/test/macos-app-routes.test.ts),
  [`give vimma-open the test profile, which a forwarded or started Vimma both take`](../../tools/e2e/test/macos-app-routes.test.ts)

Allowed: two or more arguments (other than `--from`) pass through unchanged; a local app that
runs `vimma-open` with its own flags could run `vimma` with them directly. Any local program can
also name itself as any program, by `--from`, by the name of its executable or by a chain it
forges (a renamed, detached process): the names are a hint that only selects a workspace a rule
already routes to (R4), the boundary §11 accepts for programs running as you. For the same
reason the overrides the tests use are honoured. `VIMMA_OPEN_PROC` and `VIMMA_OPEN_PPID` (a fake
`/proc` and parent) give the caller no more than `--from`: what they point at comes out only as
token names. `VIMMA_BIN` (the browser) and `VIMMA_OPEN_MACOS_TOOLS` (a directory with the `ps`,
`pgrep` and `open` to run, taken only as an absolute path) make `vimma-open` run the programs they
name, as you, with the URL and names: a caller that can set them can run those programs itself,
so they grant nothing.
[`passes anything but one URL through unchanged`](../../tools/package/test/vimma-open.test.ts),
[`takes VIMMA_OPEN_MACOS_TOOLS only as an absolute path`](../../tools/package/test/vimma-open.test.ts)
