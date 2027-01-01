# Spec: statusbar-hide

Status: draft · Area: `packages/vimma-core/src/ui/statusbar.ts`, `config/config.ts`,
`config/defaults.ts`, `keys/actions.ts`, `keys/cmdline.ts`;
`src/browser/base/content/vimma/ui/statusbar.mts`, `config/ConfigHost.sys.mts`,
`host/VimmaHost.sys.mts`; `src/browser/themes/shared/vimma/statusbar.css`, `cmdline.css`,
`notice.css`; `docs/security/06-chrome-ui-rendering.md` · Upstream patches: none · ADR: none

Issue: [#2835](https://github.com/vimma-browser/vimma/issues/2835)

Builds on the status bar of [m2-statusbar-whichkey](m2-statusbar-whichkey.md), the hidden toolbar
of [toolbar-toggle](toolbar-toggle.md), the load line of
[statusbar-load-progress](statusbar-load-progress.md), the tab line's setting of
[tab-line](tab-line.md) and the text size of [ui-font-size](ui-font-size.md). Engine paths are
relative to `engine/` and were checked against Firefox 162.0.2. The design was not prototyped: the
Research section says which of its facts were read from the source and which the second sub-PR has
to prove in a build.

## Summary

A setting, `[statusbar] show = "auto"`, gives the status bar's line back to the page: the bar is
out of sight while a loaded page is read in normal mode, and comes back by itself whenever it has
something to say. It shows while a page loads and for a moment after the address changes, in
every mode but normal, while keys are pending, and for as long as a warning is up. The default
stays `"always"`, and an action without a default key, `statusbar.toggle`, and the command
`:statusbar` switch between the two. The bar is the only place that names the site while Firefox's
toolbar is hidden, so no setting removes it altogether.

## Problem

- The status bar always takes the window's last line ([m2-statusbar-whichkey](m2-statusbar-whichkey.md),
  "Fullscreen": "the one line Vimma promises is always visible"). On a small screen, or in a
  narrow tile of a tiling window manager, that line is a line of text less: someone who reads long
  pages or local text files in Vimma wants the whole window for the page.
- No setting or key hides it. `[statusbar] tab = false` and a narrow window only shorten what it
  shows, `ctrl+b u` hides Firefox's toolbar and not the bar, and browser fullscreen (`F11`) keeps
  the bar on purpose.
- Hiding it without more would remove more than a line. With the toolbar hidden, the default, the
  bar is the only origin indicator
  ([06-chrome-ui-rendering](../security/06-chrome-ui-rendering.md), C3), and it is where the mode,
  the pending keys, a config error and the `not secure` cue show. A hidden bar has to come back
  for each of these without being asked.

## Behaviour

1. `[statusbar] show` in `config.toml` takes `"always"` (the default) or `"auto"`. Any other value
   is a config error that names the closest value, and the last good config stays. A change to the
   line applies to every open window when the file is reloaded, without a restart.
2. With `"always"`, or with no line, nothing differs from today.
3. With `"auto"`, the page area reaches the window's bottom edge: the bar takes no room in the
   layout. When the bar shows, it is drawn over the page's last line, with the same content, order,
   height, colours and truncation as the `"always"` bar. Showing or hiding it must not resize the
   page (the page's `innerHeight` does not change and no `resize` event fires).
4. With `"auto"`, the bar is hidden only while all of these hold for the window: the selected tab
   is in normal mode; no keys are pending (no prefix, count or started sequence); the selected tab
   is not loading; no reveal time (behaviour 6) is running; and no holding segment (behaviour 7) is
   present. In every other state the bar must show.
5. So the bar shows for the whole of insert mode (a focused text field in the page, the address
   bar, or after `i`), and in `COMMAND`, `HINT`, `VISUAL`, `ELEMENT`, `HELP`, `PANEL`, `RESIZE`
   and `INDEX`. Pressing `:` or `/` shows the bar with the command line above it, and leaving the
   mode hides it again.
6. The bar shows for the reveal time, 3 seconds at the default `[ui] notice_ms` (twice its value),
   counted from each of these events: the selected tab's load ends; the selected tab's address
   changes, also without a load (a fragment, `history.pushState`); another tab, pane, view or
   workspace is selected; the window opens; the mode returns to normal; a briefly shown segment
   appears or changes (the search result, the download state, the update segment, the agent
   segment, the pop-up segment without its keys). A new event restarts the time. A change of the
   page title alone does not show the bar.
7. A holding segment keeps the bar up for as long as it is present: a config error or warning;
   `not secure`; the devices in use (`using camera, mic`); the pop-up blocked line while its keys
   count; `↓ failed` and `↓ blocked`; a security update (`⇡ … security`); an agent request that
   waits for an answer (`◇ agent 2?`); a recording in progress.
8. `statusbar.toggle` (config name `toggle_statusbar`, "Show / hide the status bar") switches
   every window between `"always"` and `"auto"`, and has no default key. `:statusbar` does the
   same, and `:statusbar always` and `:statusbar auto` set a known state; `Tab` completes the two
   words. The notice says `status bar: auto` or `status bar: always`. A toggle lasts until a
   restart or until the `show` line changes, as `ctrl+b u` does for the toolbar.
9. DOM fullscreen (a video, a page's `requestFullscreen`) and customize mode hide the bar in both
   settings, as today. Browser fullscreen (`F11`) follows the setting.
10. A private window follows the setting, and the bar says `private` whenever it shows (open
    question 5).
11. The setting is the same with Firefox's toolbar shown or hidden.
12. The command line, the rename prompt, the agent's question, `:mcp request`, `:api token` and
    the update prompt open above the bar while it shows. A notice sits above the bar while the bar
    shows, and at the window's foot while it is hidden; neither covers the other.
13. The load line of `[statusbar] progress` shows on the bar's top edge as today, because the bar
    shows for the whole load.
14. The bar follows Vimma's theme in both settings, from the built-in palette or an Omarchy theme,
    dark or light. Drawn over the page it is opaque, so that page text never shows through it.
15. A screen reader hears the mode when it changes in both settings, also while the bar is hidden.
16. With reduced motion set in the system, and without it, the bar shows and hides at once, with
    no slide or fade.

Out of scope: a setting that never shows the bar (open question 1); a compact indicator in a
corner of the page instead of the bar (open question 4); a bar at the top of the window; a
setting per window, workspace or site; moving the tab line, which has its own setting
(`[ui] tabline`); revealing the bar with the pointer at the window's bottom edge.

## Research

### Vimma today

- **Placement** ([m2-statusbar-whichkey](m2-statusbar-whichkey.md), "Placement";
  `src/browser/base/content/vimma/ui/statusbar.mts`). `#vimma-statusbar` is appended to the chrome
  `<body>` right after `#browser`. The body is a flex column, so the bar is the window's last row
  and the page area ends above it.
- **Height** (`src/browser/themes/shared/vimma/statusbar.css`). `--vimma-statusbar-height` on the
  root is 20 px times the font scale, and 0 in DOM fullscreen and customize mode, where the bar
  is `display: none`. The bar has `z-index: 5`.
- **What sits on the bar.** The notice is `position: fixed` with its bottom at
  `--vimma-statusbar-height` plus 0.5 rem (`notice.css`). The command line's container is
  inserted before the bar in the document (`ui/cmdline.mts`), and its panel is
  `position: absolute` at the container's bottom (`cmdline.css`), so it ends where the bar
  starts. The pickers and the help overlay use the height only to limit their own
  (`picker.css`, `help-overlay.css`). The tab line is a row of `#navigator-toolbox` at the
  window's top and only reuses the height's value (`tabline.css`).
- **Content as data** (`packages/vimma-core/src/ui/statusbar.ts`). Core builds the bar as
  segments with an id, a side and a priority, and `fitStatus` fits them to the width. The
  security cues (`security`, `sharing`, `private`) and the address that keeps its registrable
  domain are added only while the toolbar is hidden.
- **Modes** (`packages/vimma-core/src/keys/modes.ts`). The host reports `normal`, `insert`,
  `visual`, `command`, `hint`, `element`, `help`, `panel`, `resize` and `index`; a pending prefix
  is not a mode and shows as the `pending` segment.
- **Local files carry no warning.** `securityFromState` (`statusbar.ts`) gives `neutral` for a
  `file:` page, an `about:` page and the start page, so reading a local text file leaves no
  holding segment.
- **The neighbours' settings.** `[ui] tabline` takes `"auto"`, `"always"` or `"off"` and lives in
  the pref `vimma.ui.tabline`, which `:tabline` also writes (`ui/tabline.mts`); `[ui] toolbar`
  takes `"shown"` or `"hidden"` and lives in `vimma.ui.toolbar.hidden`, which `ctrl+b u` and
  `:toolbar show | hide` write (`ui/toolbar.mts`, `keys/cmdline.ts`). `[statusbar]` has `tab` and
  `progress` (`docs/config.md`).
- **Accessibility.** The bar is `role="status"` with `aria-live="off"`, and a visually hidden
  child with `aria-live="polite"` holds the mode's name (m2-statusbar-whichkey, "Accessibility").
- **The origin indicator.** C3 requires that the status bar "always show the selected page's real
  address" while the toolbar is hidden, and the minimal bar for typing an address shows no site
  identity ([06-chrome-ui-rendering](../security/06-chrome-ui-rendering.md)).

### Firefox (engine/, Firefox 162.0.2)

- **The link status panel.** A hovered link's address shows in `#statuspanel`
  (`browser/base/content/main-popupset.inc.xhtml:1065`), which is `position: absolute` with
  `bottom: 0; left: 0` in the page area (`browser/themes/shared/tabbrowser/content-area.css:697–709`).
  Today it ends above the status bar, because the page area does. With the bar drawn over the
  page's last line, the two would share that line.
- **DOM fullscreen names the site itself.** Entering it shows `#fullscreen-warning`
  (`browser/base/content/fullscreen-and-pointerlock.inc.xhtml:5`), whose text carries the
  page's base domain (`browser/base/content/browser-fullScreenAndPointerLock.js:107–123`).

### Not checked in a build

- That a `position: fixed` bar at the window's bottom paints above both panes of a split, the
  side panel and a devtools toolbox docked at the bottom, at the bar's present `z-index`.
- Where `#statuspanel` paints against the overlaid bar, and whether it can be raised by the bar's
  height while the bar shows.
- That the `aria-live` region keeps announcing while the bar's box is not painted.
- That no surface reads `--vimma-statusbar-height` in a way that assumes the bar takes layout
  room.

Sub-PR 2 starts with a mochitest that measures these, before any other code (Delivery).

## Design

1. **The setting is `[statusbar] show`, with the values `"always"` and `"auto"`.** It sits in the
   bar's own table beside `tab` and `progress`, and its values are the tab line's words for the
   same two ideas, so that a reader of `config.toml` meets one vocabulary. Rejected:
   `[ui] statusbar`, because a `[statusbar]` table exists and a table and a key of one name in two
   places read as one setting; `"shown"` and `"hidden"`, the toolbar's words, because the bar is
   never simply hidden.
2. **The default is `"always"`.** Nothing changes for a profile without the line, because the bar
   is how a new user learns the modes, and because it is the origin indicator of the default,
   hidden toolbar.
3. **There is no value that never shows the bar.** With the toolbar hidden, no other surface says
   which site a page belongs to, that it is not secure, that it uses the camera or that
   `config.toml` has an error, so a bar that stays away would remove each of those cues without
   a replacement. `"auto"` gives the same line back for reading, which is the stated need
   (open question 1).
4. **Hidden is the exception, defined by a short list of conditions.** The bar is hidden only in
   normal mode with nothing pending, nothing loading, no reveal time running and no holding
   segment (behaviour 4), because a rule that names when the bar may be away fails safe: a new
   mode or a new warning shows the bar unless someone decides otherwise. Rejected: a list of
   events that show the bar, because every later feature would have to remember to add itself.
5. **The bar shows for the whole of insert mode.** Typing into a page is the moment the site's
   name matters most: a password or a card number goes to whoever the page is. The mode badge
   also tells the user that keys now reach the page. Rejected: showing only the badge, or only for
   the reveal time, because the address would be gone while the user types (open question 2).
6. **Arriving somewhere shows the bar for a moment.** A load, a changed address, a newly selected
   tab, pane, view or workspace and a new window each show the bar for the reveal time, so that
   the user reads the site's name on arrival, where Firefox's address bar would show it. A change
   of the title alone does not count, because a page sets its title as often as it likes and
   could keep the bar up or flash it.
7. **The reveal time is twice `[ui] notice_ms`.** That is 3 seconds at the default, the time a
   short notice stays, and a user who slows notices down gets a slower bar without a second
   setting, since both are text that shows for a moment and goes (open question 6).
8. **Warnings hold the bar.** Each segment says in core whether it holds the bar (behaviour 7),
   shows it briefly, or neither, as data beside its priority, so that the rule is tested in
   vitest with the segments themselves. A warning holds because it is a state that lasts, and a
   warning that left after 3 seconds would read as resolved. A running download and a connected
   agent show the bar briefly and do not hold it, because both can last for hours and would turn
   `"auto"` into `"always"` (open question 7).
9. **In `"auto"` the bar leaves the layout and is drawn over the page's last line.** The bar is
   `position: fixed` at the window's bottom, and `#browser` takes the room it had. Showing and
   hiding then never resizes the page, so that a mode change does not move the page's layout,
   fire `resize` in it or tell it more than the focus change already does. The cost is that a
   shown bar covers the page's last line, also a field at the bottom of the page while the user
   types into it. Rejected: giving the room back to the layout at each show, because the page
   would jump on every `i`, `:` and `ctrl+b` (open question 3).
10. **The whole bar shows, not a smaller one.** The shown bar is the `"always"` bar, built by the
    same code from the same segments, because C3's rules (the registrable domain kept whole, the
    cues before the address) are tested against it and a second, smaller renderer would need the
    same rules proved again. Rejected: a few characters in a corner of the page, because there is
    no room for an address in them (open question 4).
11. **One state for every window, in a pref.** `vimma.ui.statusbar` (string, default `"always"`)
    is observed in every window; `ConfigHost` writes it from the config at startup and when the
    line changes, and the toggle writes it too, as `vimma.ui.tabline` and
    `vimma.ui.toolbar.hidden` work, so that the three settings of the window's chrome apply in the
    same way. The root attribute `vimma-statusbar-auto` marks the setting and
    `vimma-statusbar-hidden` the hidden state.
12. **Two heights.** `--vimma-statusbar-height` stays the height of the bar that is on screen: its
    present value while the bar shows, 0 while it is hidden. A new `--vimma-statusbar-room` is
    the height the bar takes in the layout: the same in `"always"`, 0 in `"auto"`. The notice
    keeps using the first, so it sits above a shown bar and at the window's foot otherwise. The
    command line's container and the other prompts add the first minus the second to their
    bottom, so that they sit on the shown bar in `"auto"` and are unchanged in `"always"`.
    Reason: one property cannot say both where the page ends and where the bar's top edge is.
13. **The toggle has no default key.** The setting is one that most users set once, and a free
    prefix key is better kept for an action used daily, so the action ships unbound with the
    command `:statusbar`, and `toggle_statusbar = ["prefix+…"]` under `[keys]` binds it. The
    toggle writes the pref and not the file, because a key press must not edit `config.toml`.
14. **Only the user's own keys and the full control role switch it.** `statusbar.toggle` is not in
    the set of keys an agent may send (`vimma_keys`' whitelist) and the agent role of the control
    socket cannot run `:statusbar`, because an agent that could hide the origin indicator could
    prepare a page that imitates it. A page has no way to reach the pref.
15. **The conditions come from the chrome's own state.** The load and the address change are read
    from the tab's progress listener, the security state from the browser, and the mode from the
    host's status, as the shown bar reads them today, so that a page cannot hold the bar away by
    anything it does short of never being loaded, focused or navigated.
16. **The mode is announced while the bar is hidden.** The hidden state removes the bar from
    painting and from the pointer (`visibility: hidden` on the bar with the live region kept
    outside that rule, or an equivalent that the feasibility test proves), so that a screen
    reader user loses nothing in `"auto"`.
17. **No animation.** The bar appears and disappears at once, because it can do so on every key
    sequence and a slide that often is motion the user did not ask for.
18. **Fullscreen.** DOM fullscreen hides the bar in both settings, since the page asked for the
    whole screen and Firefox names the site in its own warning there (Research). Browser fullscreen follows the
    setting, so that `"auto"` with `F11` gives the page every pixel while it is read.
19. **No feature flag.** Sub-PR 1 adds logic that nothing calls, sub-PR 2 adds the setting
    complete, and sub-PR 3 adds the toggle, so `main` never holds a half-built setting.

## Security and privacy

The change lets the origin indicator of the default configuration leave the screen, so it is
covered by [06-chrome-ui-rendering](../security/06-chrome-ui-rendering.md). Each implementing
pull request gets the separate security review that `docs/security/` changes need, by a session
that did not write it, and updates section 06 in the same change.

- **What C3 becomes.** "The status bar must always show the selected page's real address" gains
  the setting: with `"always"` it is unchanged; with `"auto"` the bar must show in every state
  but the hidden one of behaviour 4, and whenever it shows, every rule of C3 (the registrable
  domain, the order of the cues, `about:blank from …`) holds as written. Each reveal condition
  gets a test linked from C3.
- **What is lost.** While a loaded page is read in normal mode, nothing on screen names the site.
  The user saw the name when they arrived (decision 6) and sees it again on the first key that
  leaves normal mode, but not in between.
- **Imitation.** With the toolbar hidden there is already no strip of the window that a page
  cannot draw on. With `"auto"` a page can draw a copy of the status bar on its own last line,
  showing another address, and no real bar beside it contradicts the copy until the bar next
  shows. When it shows, the real bar covers that line (decision 9). The setting is off by
  default, the guide states this trade-off where it describes the setting, and the whole toolbar
  with the site's identity is one `ctrl+b u` away.
- **Typing.** Focus in a text field puts the tab in insert mode, which shows the bar
  (decision 5). A page that reads keys without a focused field, through the keys a site keeps
  ([site-unbind](site-unbind.md)), gets them in normal mode with the bar hidden; those
  keys are listed for that site in the user's own `config.toml`.
- **Warnings are never hidden.** `not secure`, the devices in use, a config error and a waiting
  agent request hold the bar (decision 8). Permission prompts are unchanged: they hang from the
  address bar at the top with the site's identity.
- **Who can switch it.** The user's `config.toml`, their own key or command, and the full control
  role, which can already do everything. Not a page, and not an agent (decision 14).
- **Pop-up windows** keep Firefox's read-only address bar, as today.
- **Privacy.** The setting is one string in `config.toml` and one pref. Nothing is stored or
  sent. A page cannot learn the setting from its size, because the page area does not change
  when the bar shows (behaviour 3).

## Tests

Written first and seen to fail.

- **vitest** (`packages/vimma-core/test/statusbar.test.ts`, `config-v2.test.ts`,
  `config-reference.test.ts`, `cmdline.test.ts`):
  - `show takes always and auto, and defaults to always` and
    `an unknown show names the closest value` (behaviours 1 and 2);
  - `auto hides only in normal mode with nothing pending, loading or held` (behaviour 4);
  - `every mode but normal shows the bar`, over `MODES`, so that a new mode fails it until it is
    decided (behaviour 5);
  - `a load, an address change and a selected tab start the reveal time`,
    `a title change does not`, and `the reveal time is twice notice_ms` (behaviour 6);
  - `each warning holds the bar`, one case per holding segment, and
    `a running download and a connected agent do not hold it` (behaviour 7);
  - `every segment says whether it holds, shows briefly or neither`, which fails for a new
    segment without the field (decision 8);
  - `:statusbar toggles, and takes always and auto` (behaviour 8);
  - `vimma_keys cannot reach statusbar.toggle` (decision 14).
- **mochitest** (`tests/browser/browser_vimma_statusbar_auto.ts`, new):
  - `a_fixed_bar_paints_over_panes_and_the_side_panel`, the feasibility check of Research, first
    in sub-PR 2;
  - `always_is_unchanged` (behaviour 2);
  - `auto_gives_the_page_the_last_line_and_never_resizes_it`, which counts `resize` events and
    compares `innerHeight` across a show and a hide (behaviour 3);
  - `insert_mode_shows_the_bar_with_the_address` and `the_command_line_sits_on_the_bar`
    (behaviours 5 and 12);
  - `a_load_and_a_pushstate_show_the_bar_for_the_reveal_time` and
    `selecting_a_tab_shows_the_bar` (behaviour 6);
  - `not_secure_and_a_config_error_hold_the_bar` (behaviour 7);
  - `the_toggle_and_the_command_switch_every_window` and `a_reload_applies_the_line_to_open_windows`
    (behaviours 1 and 8);
  - `dom_fullscreen_hides_and_f11_follows_the_setting` (behaviour 9);
  - `a_private_window_says_private_when_the_bar_shows` (behaviour 10);
  - `a_notice_sits_at_the_foot_while_hidden_and_above_the_bar_while_shown` (behaviour 12);
  - `the_load_line_shows_during_the_load` (behaviour 13);
  - `the_overlaid_bar_is_opaque_and_takes_the_theme` (behaviour 14);
  - `the_mode_is_announced_while_hidden` (behaviour 15);
  - `the_bar_has_no_transition` (behaviour 16);
  - `the_agent_role_cannot_switch_it` (decision 14).
- **mochitest** (`tests/browser/browser_vimma_toolbar.ts`): the C3 tests run again with
  `"auto"` and the bar shown (behaviour 3, Security).
- **e2e** (`tests/e2e`): one scenario with `"auto"`: a loaded page with the bar hidden, then `:`
  with the bar and the command line, each with a screenshot baseline.
- **Screenshots looked at for each sub-PR**: the hidden and the shown state in an Omarchy theme
  and in a stock theme, dark and light, with a split and with the side panel open.

## Docs and changelog

- `docs/guide.md`, "Status bar": the opening sentence says the bar is there by default and names
  the setting; a new paragraph describes `"auto"`, when the bar shows, and the trade-off for the
  site's name; "Hiding the toolbar" and the `config.toml` section gain the line.
- `README.md` and the contributor instructions: "always-visible status bar" stays true of the
  default and is left as it is.
- `docs/config.md`, `defaults.toml`, `docs/bindings.md`, `docs/bindings.json` and the help
  snapshot, regenerated by `npm run gen-docs`; the `ctrl+b ?` overlay is screenshotted in
  sub-PR 3.
- `docs/security/06-chrome-ui-rendering.md`, C3, as Security describes, with links to the tests;
  `docs/security/12-agents-mcp.md`, the rule of decision 14.
- [m2-statusbar-whichkey](m2-statusbar-whichkey.md): a `(Since changed: …)` note at "Placement",
  "Fullscreen" and "Bottom UI".
- Changelog, from the commit subjects: `feat(ui): the status bar can hide while a page is read`
  and `feat(keys): an action and a command switch the status bar's setting`.

## Delivery

Each sub-PR touches the origin indicator, so each gets the separate security review and updates
`docs/security/06-chrome-ui-rendering.md` where its behaviour changes what C3 says.

1. **The rule, in core.** The hold and brief fields on every segment and the pure function that
   decides shown or hidden from the mode, the pending keys, the load, the reveal time and the
   segments, with the vitest cases of behaviours 4 to 7. Nothing calls it yet and nothing is
   user-visible.
2. **The setting.** `[statusbar] show`, the pref, the overlaid bar, the two heights, the reveal
   timer, behaviours 1 to 7 and 9 to 16, the guide, `docs/config.md`, C3 and the e2e scenario.
   It starts with the feasibility mochitest; if the overlaid bar cannot paint over the panes or
   keep its announcements, the sub-PR stops and decisions 9 and 16 are revised before more is
   built.
3. **The toggle.** `statusbar.toggle`, `toggle_statusbar` without a default key, `:statusbar`,
   behaviour 8, the agent rule of decision 14 with its test and its line in section 12, the
   regenerated bindings docs and help snapshot, and the status change to `implemented`. It is a
   keymap change, so it is a pull request of its own and does not run beside another keymap
   change.

## Open questions

1. **A value that never shows the bar.** Options: (a) only `"always"` and `"auto"`; (b) also
   `"never"`, which hides the bar in every state; (c) `"never"`, accepted only together with
   `[ui] toolbar = "shown"`, where Firefox's address bar names the site. (a) keeps every cue;
   (b) is the fewest pixels but leaves the default, hidden toolbar with no origin indicator, no
   mode and no config error on screen; (c) is safe but trades one line for a taller toolbar, the
   opposite of the aim. Recommendation: (a), as decision 3 says.
2. **Insert mode.** Options: (a) the bar shows for the whole of insert mode; (b) it shows for the
   reveal time when insert mode starts, then hides; (c) it stays hidden in insert mode. (a)
   keeps the site's name on screen while the user types; (b) and (c) give more room to someone
   who writes long text in a page, and leave the address away during exactly that. Recommendation:
   (a), as decision 5 says.
3. **Over the page, or room in the layout.** Options: (a) the shown bar is drawn over the page's
   last line and the page never resizes; (b) the page area shrinks by one line each time the bar
   shows; (c) over the page, except in insert mode, where the page shrinks. (a) is steady and
   tells the page nothing, but covers the page's last line, also a field docked at the bottom
   while it is typed into; (b) covers nothing but moves the page on every `:` and `ctrl+b`; (c)
   resizes only when focus enters or leaves a field, at the cost of two behaviours to test.
   Recommendation: (a) first, and (c) as a follow-up if covered fields prove a problem in use.
4. **The shape of the shown bar.** Options: (a) the whole bar; (b) a compact indicator in a
   corner (the mode and the pending keys), with the whole bar only for arrivals and warnings. (a)
   is one renderer whose truncation rules are already tested; (b) covers less of the page but is
   a second surface with its own rules, and has no room for an address. Recommendation: (a), as
   decision 10 says.
5. **Private windows.** Options: (a) a private window follows the setting; (b) a private window
   always shows the bar. (a) is one rule, and `private` shows at every arrival and in insert
   mode; (b) keeps the lasting sign that Firefox's toolbar gives a private window, at the cost
   of the line where the setting was chosen to save it. Recommendation: (a).
6. **The reveal time.** Options: (a) twice `[ui] notice_ms`, 3 seconds at the default; (b) a
   fixed 3 seconds; (c) a new key, `[statusbar] auto_ms`. (a) follows a setting the user may
   already have tuned and adds no key; (b) is simplest; (c) is exact but a key few would touch.
   Recommendation: (a), as decision 7 says.
7. **A connected agent.** Options: (a) the agent segment shows the bar briefly when it changes,
   and holds it only while a request waits for an answer; (b) a connected agent, or one with a
   grant to act without asking, holds the bar. (a) keeps `"auto"` useful during long agent
   sessions, and the agent acts only in its own workspace; (b) keeps `◇ agent granted` on screen
   for as long as it is true. Recommendation: (a), as decision 8 says.
8. **A default key for the toggle.** Options: (a) none, only `:statusbar` and a key the user
   binds; (b) a prefix key. (a) spends no key on a rarely used switch; (b) is quicker to find, and
   a change to the default keys is a pull request of its own. Recommendation: (a), as decision 13
   says.
