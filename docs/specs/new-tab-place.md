# Spec: new-tab-place

Status: implemented · Area: core (`packages/vimma-core/src/config/config.ts`, `config/defaults.ts`,
`keys/actions.ts`, `workspaces/tabs.ts`), host (`host/tab-ops.mts`, `host/runners.mts`,
`config/ConfigHost.sys.mts`, `workspaces/WindowWorkspaces.sys.mts`), and Firefox's
`Tabbrowser.sys.mjs` (decision 10) · Upstream patches: one more hunk in
`src/browser/components/tabbrowser/Tabbrowser-sys-mjs.patch` · ADR: none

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
6. With a split shown and `[panes] new_tab = "alone"`, a new tab **must** go right after the
   split's tabs with `"end"` and `"after"`, as today, and right before them with `"before"`. With
   `[panes] new_tab = "pane"` the tab takes the focused pane and the key does not apply
   (decision 8).
7. With a pinned current tab, `"after"` and `"before"` **must** put a new tab at the first place
   after the pinned tabs (decision 8).
8. A new tab opened in the background without an opener, such as a bookmark opened in a
   background tab from the side panel, **must** follow the key as a foreground one does
   (decision 9).
9. `new_tab_after` and `new_tab_before` **must** open one new tab right after or right before
   the current tab whatever the key says, with the rules of behaviours 4, 6 and 7. They have no
   default keys, can be bound in `[keys]`, and run from the command line by their names
   (`:new_tab_after`) (decision 6).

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
- The hunk passes only an index, not a tab group: a new tab next to a tab of a Firefox tab group
  joins the group when it lands inside it, and stays outside when it lands at the group's first
  or last place. Vimma's workspaces do not use tab groups.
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
   for every user on upgrade. Keeping it also matches Firefox and tmux. The default is
   reconsidered once the key has been in use (decision 7).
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
6. **One tab is placed with two actions, `new_tab_after` and `new_tab_before`, without default
   keys.** They give both a binding and a command with the least new code: an action name
   already runs from the command line as typed, so the parser does not change. Rejected for
   now: Vim's ranges on `:tabnew` (`:-tabnew`, `:0tabnew`, `:$tabnew`), because the command line
   has no ranges and they would be parsed for one command only, give no key, and `:+tabnew`
   means after the next tab in Vim, which is easy to misread. Ranges can follow later without
   changing the actions.
7. **The default stays `"end"`, and is revisited once the key is in use.** It stays because
   nothing then changes for anyone on upgrade (decision 2), and it is revisited later so that
   whether `"after"` should become the default is judged from how the key is used, not guessed.
8. **A split and a pinned tab keep the nearest place.** With a split shown, `"end"` and
   `"after"` keep the split rule ([new-tab-in-split](new-tab-in-split.md), decision 3) and
   `"before"` puts the tab right before the split's tabs, because the split rule already means
   "next to where it was opened" and `"end"` beside a split would change implemented behaviour.
   With a pinned current tab both values give the first place after the pinned tabs, because
   Firefox keeps pinned and unpinned tabs apart and that place is the nearest one to the pinned
   tab; sending it to the end, as `browser.tabs.insertAfterCurrentExceptPinned` does, would
   lose the tab far from where it was opened. With `[panes] new_tab = "pane"` the tab fills the
   focused pane, so there is no place in the tab line to choose.
9. **The key covers a background tab without an opener.** The aim is keeping related tabs
   together, and a tab opened in the background is as related to the current tab as one shown
   at once, so one rule covers every tab that would otherwise default to the end.
10. **The tab is placed by one hunk in `#insertTabAtIndex`, in Vimma's existing
    `Tabbrowser-sys-mjs.patch`.** In the branch that runs only when no index was given, the hunk
    asks Vimma for the place. It is the only option that sees whether an index was given, the
    opener and the bulk flag, so it meets decisions 3 and 4 without guessing, and it handles
    `"before"`. The patch's line in ADR-003's patch register gains the hunk (its count and a
    sentence on what it does) in the implementing pull request. Rejected: setting
    `browser.tabs.insertAfterCurrent` from the key, because it has no `"before"`, overwrites a
    pref the user may have set (decision 5) and places other workspaces' background tabs by the
    user's current tab (decision 4). Fallback, only if the hunk proves impossible: moving the
    tab when `TabOpen` fires, as `PaneView` does for a split, with an exemption for each caller
    that places a tab at the end on purpose (a reopened tab that was last, a bookmark set opened
    from the last tab) listed in the implementing pull request, because a listener cannot tell
    such a tab from one that defaulted there (Research).

## Security and privacy

No new surface. The key changes only the order of tabs in the shown workspace; moving a tab does
not change its container, so workspace routing (`docs/security/02-workspace-routing.md`) is
unaffected. A page cannot set it: it is read from `config.toml`. Agent tabs are excluded by
decision 4, so an agent cannot use the key to put a tab among the user's.

## Tests

Written first and seen to fail.

- vitest, `packages/vimma-core/test/config.test.ts`, `[tabs] new_tab`: the default, the three
  values, a wrong value with its nearest name, a wrong type, a near miss of the key; the
  defaults file lists it (behaviour 1). `test/newtabplace.test.ts`: the index for each value,
  a split's span (behaviours 2, 3 and 6). `test/cmdline.test.ts` and `test/keymap.test.ts`: the
  actions run by name, have no default key and can be bound (behaviour 9).
- mochitest, `browser_vimma_config.ts`, `tabs_new_tab_applies_live`: the key reaches the host
  and its default comes back without the file (behaviour 1).
- mochitest, `browser_vimma_new_tab_place.ts`:
  `end_keeps_firefoxs_place` (behaviour 2);
  `after_and_before_place_a_new_tab_next_to_the_current_one`, for `t`, `ctrl+t`, `:tabnew`,
  `:tabnew` with an address, `P` and a link from another app (behaviour 3);
  `other_workspaces_tabs_are_stepped_over` (behaviour 4);
  `a_link_a_reopened_tab_and_an_agents_tab_keep_their_place` (behaviour 5);
  `a_new_tab_from_a_split_goes_beside_it` (behaviour 6), `next_to_a_pinned_tab` (behaviour 7)
  and `a_background_tab` (behaviour 8);
  `new_tab_after_and_before_ignore_the_key`, by key and from the command line (behaviour 9);
  `a_new_panes_tab_keeps_the_split_order`: a split's own pane tab still goes right after the pane
  it came from.
  A restored session and a bookmark-folder set are not tested here: the first is opened with
  `bulkOrderedOpen` or `insertTab: false` and the second with an index for each tab, and the
  hunk runs only for a tab with neither (decision 10).
- e2e, `issue-2743-new-tab-place`: with a config fixture setting
  `"after"`, `ctrl+b c` from the second of four tabs, and a screenshot of the tab line.

## Docs and changelog

`docs/guide.md`: the key in "config.toml", a short section on where a new tab opens (linked from
"Features at a glance"), and a line where `:tabnew` and `ctrl+b c` are described. `docs/config.md`
and `defaults.toml` are regenerated. The changelog line comes from the commit subject.

## Delivery

1. The key: config, host, tests, guide.
2. The actions `new_tab_after` and `new_tab_before` (decision 6). They add no default key, so
   they landed with the key in one pull request, which regenerated the bindings docs.
