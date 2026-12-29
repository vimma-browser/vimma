# Spec: new-tab-place

Status: draft · Area: core (`packages/vimma-core/src/config/config.ts`, `config/defaults.ts`,
`keys/actions.ts`), host (`host/tab-ops.mts`, `config/ConfigHost.sys.mts`), and Firefox's
`Tabbrowser.sys.mjs` if open question 5 is answered with a patch · Upstream patches: none decided
(open question 5) · ADR: none

Issue: [#2743](https://github.com/vimma-browser/vimma/issues/2743)

## Summary

`[tabs] new_tab` in `config.toml` chooses where a new tab goes in the tab line: at the end (the
default, as today), right after the current tab, or right before it. Tabs that belong together
then stay together without moving each one by hand after opening it.

## Problem

A new tab opened with `ctrl+t`, `ctrl+b c`, `t` or `:tabnew` goes to the end of the workspace's
tabs. With many tabs open, a tab opened for the page being read lands far from it, and `gt`,
`gT` and `alt+1..9` no longer reach it in one step. The only remedies are moving the tab
afterwards (`ctrl+shift+pageup`, `ctrl+shift+pagedown`, `:tabmove`), or setting Firefox's
`browser.tabs.insertAfterCurrent` in `about:config`, which covers the right side only and is not
part of `config.toml`.

Example: tabs `mail`, `docs`, `issue` (current), `news`, `video`. `ctrl+t` gives `mail`, `docs`,
`issue`, `news`, `video`, `new tab`. With `new_tab = "after"` it gives `mail`, `docs`, `issue`,
`new tab`, `news`, `video`; with `"before"`, `mail`, `docs`, `new tab`, `issue`, `news`, `video`.

Two cases already place a tab next to its origin, and stay as they are: a tab opened from a link
goes after its page, and a new tab opened while a split shows goes right after the split's tabs
([new-tab-in-split](new-tab-in-split.md)).

## Behaviour

1. `[tabs] new_tab` accepts `"end"` (the default), `"after"` and `"before"`. Any other value
   **must** be an error at its line with the nearest name, and a value that is not a string
   **must** say what it got. The key applies live, like the other `[tabs]` keys.
2. With `"end"`, every new tab **must** go where it goes today.
3. With `"after"`, a new tab without a place of its own (behaviour 5) **must** sit right after
   the current tab; with `"before"`, right before it. This covers `ctrl+t`, `ctrl+b c`, `t`,
   `:tabnew` with or without an address, `P`, a bookmark opened in a new tab, a link from another
   app and `vimma-ctl open`.
4. The tabs of other workspaces are not counted: "right after" and "right before" are places in
   the shown workspace's tab line, the side panel's list, and the order `gt`, `gT` and `alt+1..9`
   walk.
5. A tab that comes with its own place **must** keep it under every value: a tab opened from a
   link (after its page, following the tabs already opened from it), a closed tab reopened with
   `ctrl+shift+t` (its old index), the tabs of a restored session, the tabs of a bookmark-folder
   set (`:bookmarkfoldertabs`, after the current tab in the set's order), and a tab an agent
   opens in the agent workspace.
6. How the key meets a shown split, a pinned current tab and a tab opened in the background is
   open (open questions 3 and 4). The recommended answers are: a tab opened from a split goes
   after the split's tabs, or before them with `"before"`; next to a pinned tab it takes the
   first place after the pinned tabs; and a background tab follows the key as a foreground one
   does.

## Research

Firefox 162.0.2, read in the engine tree; none of it was run for this spec.

- `browser/components/tabbrowser/Tabbrowser.sys.mjs` `#insertTabAtIndex` (lines 5528 to 5611)
  places every tab. A tab given `tabIndex` or `elementIndex` goes there. Without one it goes to
  the end, unless it has an opener and `browser.tabs.insertRelatedAfterCurrent` is on, or
  `browser.tabs.insertAfterCurrent` is on; then it goes after the opener, after the last tab
  already opened from that opener, or after the selected tab. After a tab of a split view it
  goes after the split's wrapper. It joins the tab group of the tab it follows. The result is
  clamped so that pinned and unpinned tabs stay apart.
- `browser/app/profile/firefox.js` lines 1158 to 1166: `browser.tabs.insertRelatedAfterCurrent`
  defaults to `true`, `browser.tabs.insertAfterCurrent` to `false`, and
  `browser.tabs.insertAfterCurrentExceptPinned` (send the tab to the end when the tab it would
  follow is pinned) to `false`. No pref places a tab before the current one.
- `browser.tabs.insertAfterCurrent` uses the selected tab for every tab opened without an index,
  whoever opened it and whatever its container: it has no notion of Vimma's workspaces, so a tab
  opened in the background for another workspace lands after the user's current tab in the
  window's full tab order.
- Tabs opened in bulk are exempt from both prefs (`bulkOrderedOpen`, line 5553): the tabs of a
  restored session (`createTabsForSessionRestore`, line 5110, which also inserts them itself with
  `insertTab: false`) and `loadTabs` with several addresses (lines 2810 to 2819, which computes
  one index for the set when `insertAfterCurrent` is on).
- `browser/components/sessionstore/SessionStore.sys.mjs` line 4582: a reopened tab is given its
  old index as `tabIndex`.
- `#moveTabNextTo` (line 8290): moving an unpinned tab next to a pinned one puts it at the first
  unpinned place, and moving a tab next to a tab of a split view moves it next to the split's
  wrapper, never into it.
- `TabOpen` (`#fireTabOpen`, line 5703) carries no record of whether the tab was given an index,
  so a listener cannot tell a tab placed at the end on purpose from one that defaulted there.
- `browser/base/content/browser-commands.js` line 228, `BrowserCommands.openTab`, and
  `browser/modules/URILoadingHelper.sys.mjs` `openLinkIn`: neither takes an index for the new
  tab.

Vimma, at the commit this spec was written against:

- `new_tab` and `:tabnew` call `BrowserCommands.openTab()` (`host/tab-ops.mts`, `newTab`);
  `:tabnew <address>` and `P` call `openTrustedLinkIn` (`openUrl`, `openTyped`); `vimma-ctl open`
  calls `gBrowser.addTab` (`ctl/VimmaControl.sys.mts`). None passes an index, and Vimma does not
  set `browser.tabs.insertAfterCurrent`.
- With a split shown, `split/PaneView.mts` `#placeBeside` moves a new foreground tab right after
  the split's tabs, but only a tab without an opener that is the last tab of the strip
  ([new-tab-in-split](new-tab-in-split.md), decision 3).
- A bookmark-folder set passes an index for each tab (`host/bookmark-actions.mts`, `openSet`).
  An agent's tab is opened in the background in the agent workspace's container, after the
  agent's idle tab when it has one (`ctl/agent-page-commands.mts`).
- The command line has no ranges: `parseCommandLine` (`keys/cmdline.ts`) reads a leading number
  as a PDF page (`:12`) and any other first word as a command, an action name or a `[commands]`
  name. An action name runs from the command line as typed (`:new_tab`).

Other tools:

- Vim, as documented in Neovim 0.12.6's `:help :tabnew` (`runtime/doc/tabpage.txt`): `:tabnew`
  opens after the current tab page; `:.tabnew` is the same, `:-tabnew` opens before the current
  one, `:+tabnew` after the next one, `:0tabnew` before the first, `:$tabnew` after the last, and
  `:{N}tabnew` after tab page N.
- tmux 3.8, `man tmux`, `new-window`: `-a` inserts the window at the next index after the
  target window and `-b` before it; without them it takes the first free index.

## Design

1. **One key, `[tabs] new_tab`, with `"end"`, `"after"` and `"before"`.** It sits with the other
   tab settings in `[tabs]`, and it mirrors `[panes] new_tab`, which answers the same question
   for a split. A list of values is used because the left side is asked for as much as the right
   and a boolean could not grow to it. Rejected: documenting `browser.tabs.insertAfterCurrent`
   as the answer, because it has no "before", lives outside `config.toml` and ignores workspaces
   (Research).
2. **The default is `"end"`.** Where a new tab lands decides the number of every tab after it
   (`alt+1..9`, `:tab N`, `gt` with a count), so a new default would change what those keys reach
   for every user on upgrade. Whether it should change later is open question 2.
3. **A tab with a place of its own keeps it.** Links, reopened tabs, restored sessions and
   bookmark-folder sets each have an order that means something (a page's links in the order
   they were opened, a closed tab's old place, the session as it was, the folder's order), so
   the key covers only a tab that would otherwise default to the end.
4. **The key never moves a tab of another workspace.** An agent's tabs and a tab routed to
   another workspace are not next to anything the user is looking at, so placing them by the
   user's current tab would reorder that workspace by an unrelated fact.
5. **Vimma does not write `browser.tabs.insertAfterCurrent`.** A user who set it in
   `about:config` keeps it, because overwriting a Firefox pref from `config.toml` would undo a
   choice made elsewhere without saying so. With `new_tab = "end"` and the pref on, Firefox's
   placement stands.

## Security and privacy

No new surface. The key changes only the order of tabs in the shown workspace; moving a tab does
not change its container, so workspace routing (`docs/security/02-workspace-routing.md`) is
unaffected. A page cannot set it: it is read from `config.toml`. Agent tabs are excluded by
decision 4, so an agent cannot use the key to put a tab among the user's.

## Tests

Written first and seen to fail.

- vitest, `packages/vimma-core/test/config-v2.test.ts`, `[tabs] new_tab`: the default, the three
  values, a wrong value with its nearest name, a wrong type, a near miss of the key; the
  defaults file lists it (behaviour 1).
- mochitest, `browser_vimma_config.js`, `tabs_new_tab_applies_live`: the key reaches the host
  and its default comes back without the file (behaviour 1).
- mochitest, `browser_vimma_new_tab_place.ts`:
  `end_keeps_firefoxs_place` (behaviour 2);
  `after_and_before_place_a_new_tab_next_to_the_current_one`, once per route of behaviour 3;
  `other_workspaces_tabs_are_stepped_over` (behaviour 4);
  `a_link_a_reopened_tab_and_a_bookmark_set_keep_their_place`,
  `a_restored_session_keeps_its_order` and `an_agents_tab_is_not_moved` (behaviour 5);
  `a_new_tab_from_a_split_goes_beside_it`, `next_to_a_pinned_tab` and `a_background_tab`
  (behaviour 6, as answered).
- e2e, `new-tab-place`: with a config fixture setting `"after"`, `ctrl+b c` from the second of
  four tabs, and a screenshot of the tab line.

## Docs and changelog

`docs/guide.md`: the key in "config.toml", a short section on where a new tab opens (linked from
"Features at a glance"), and a line where `:tabnew` and `ctrl+b c` are described. `docs/config.md`
and `defaults.toml` are regenerated. The changelog line comes from the commit subject.

## Delivery

1. The key: config, host, tests, guide. One pull request.
2. The per-tab choice, if open question 1 is answered with one. One pull request; with actions it
   is a keymap change, so it lands alone and regenerates the bindings docs.

## Open questions

1. **A place for one tab.** Should one new tab be placeable without changing the key?
   - (a) No: the key is enough.
   - (b) Two actions without default keys, `new_tab_after` and `new_tab_before`. A user binds
     them in `[keys]`, and each also runs from the command line by its name, with no change to
     the parser.
   - (c) Vim's ranges on `:tabnew`: `:.tabnew`, `:-tabnew`, `:0tabnew`, `:$tabnew`, `:{N}tabnew`.
     Familiar from Vim, but the command line has no ranges today, so this adds range parsing for
     one command, and gives no key. In Vim `:+tabnew` means after the next tab, not after the
     current one, which is easy to misread.
   - (d) Both (b) and (c).

   Recommendation: (b), because it gives a command and a binding with the least new code; (c)
   can follow later without changing (b).

2. **The default.** Should a new tab open after the current one by default, as in Vim?
   - (a) Keep `"end"`: nothing changes for anyone, and it matches Firefox and tmux.
   - (b) Change to `"after"`: related tabs stay together without configuration, but every tab
     after the current one gets a new number on each new tab, for every user on upgrade.

   Recommendation: (a). Revisit once the key has been in use.

3. **Splits and pinned tabs.**
   - Split shown, `[panes] new_tab = "alone"`: (a) `"end"` and `"after"` both put the tab right
     after the split's tabs, as the split rule does today, and `"before"` puts it right before
     them; (b) `"end"` means the end of the tab line also beside a split, which changes
     implemented behaviour. With `[panes] new_tab = "pane"` the tab takes the focused pane and
     the key does not apply.
   - Current tab pinned: (a) both `"after"` and `"before"` give the first place after the pinned
     tabs, since Firefox keeps pinned and unpinned tabs apart; (b) the tab goes to the end, as
     Firefox's `browser.tabs.insertAfterCurrentExceptPinned` does.

   Recommendation: (a) for both, because the split rule already means "next to where it was
   opened", and the first unpinned place is the nearest one to a pinned tab.

4. **Background tabs.** Does the key cover a new tab opened in the background without an opener
   (a bookmark opened in a background tab from the side panel)?
   - (a) Yes: one rule for every tab that would default to the end.
   - (b) No: only a tab that is shown at once, as the split rule does.

   Recommendation: (a), because the aim is keeping related tabs together and a background tab is
   as related as a foreground one.

5. **How the tab is placed.**
   - (a) Set Firefox's `browser.tabs.insertAfterCurrent` from the key. No code for `"after"`, but
     no `"before"`, it overwrites a pref the user may have set (decision 5), and it also places
     background tabs of other workspaces by the user's current tab (decision 4).
   - (b) Move the tab when `TabOpen` fires, as `PaneView` does for a split. No upstream change,
     but the listener cannot tell a tab given the last index on purpose from one that defaulted
     there (Research): a reopened tab that was last, or a bookmark set opened from the last tab,
     would be moved. Each such caller would need its own exemption, and every placed tab costs a
     second move.
   - (c) One hunk in `#insertTabAtIndex`, in the branch that runs only when no index was given,
     asking Vimma for the place. Exact: it sees the missing index, the opener and the bulk flag,
     and handles `"before"`. The cost is another hunk in `Tabbrowser-sys-mjs.patch`, which Vimma
     already carries, to keep through Firefox updates, with its line in ADR-003's patch register.

   Recommendation: (c), because it is the only option that meets decisions 3 and 4 without
   guessing; (b) if no further upstream hunk is wanted, with the exemptions listed in the
   implementing pull request.
