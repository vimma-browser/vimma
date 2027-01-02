# Spec: tabmove-one-tab

Status: draft · Area: core (`packages/vimma-core/src/workspaces/tabs.ts`, `workspaces/views.ts`,
`keys/actions.ts`, `keys/cmdline.ts`, `config/defaults.ts`), host (`host/tab-ops.mts`,
`host/browser-ops.mts`, `host/pane-ops.mts`, `host/runners.mts`) · Upstream patches: none · ADR:
none

Issue: [#2913](https://github.com/vimma-browser/vimma/issues/2913)

## Summary

`:tabmove N` on a tab that is a pane of a split moves only that tab: it leaves the split and
becomes tab N, and the rest of the split stays together. Today the whole split moves, and a
number inside the split does nothing, which reads as a command that failed. Moving a whole split
stays possible, as a move of the view: `:viewmove N`, and the keys that move it one place today.

## Problem

`:tabmove N` moves "this tab so that it becomes tab N" (`docs/guide.md`, "`:tabmove N`"). For a
tab in a split it moves the split instead, and the number then names a place the tab cannot
reach.

A workspace holds four tabs: Mail, then Calendar and Code shown together as a split, then Chat.
Each pane counts as a tab ([pane-order](pane-order.md), behaviour 1), so the tab line numbers
them 1 to 4. With Code focused:

- `:tabmove 2` does nothing and says `tab is tab 3 already`. The user asked for tab 2 and the
  tab line shows a tab 2, so the notice reads as wrong.
- `:tabmove 1` moves Calendar and Code together in front of Mail. Code is now tab 2, not tab 1,
  and a tab the user did not name has moved.
- No `:tabmove` puts Code between Mail and Calendar, or after Chat on its own. The way to do it
  is `break_pane` (`ctrl+b x`) first and `:tabmove` second, which the command does not suggest.

The cause is one rule carried over from Firefox: every tab move moves the split's wrapper
(below, Research). In Firefox's tab strip that rule is visible, because the split is drawn as
one joined element and is dragged as one. Vimma hides the tab strip, and its tab line, its tab
numbers and `{N}gt` all treat a pane as a tab, so the same rule is a surprise.

## Behaviour

The behaviours below describe the design that the open questions recommend. Each behaviour that
depends on a question names it, and changes with its answer.

The **tab's place** is its number among the tabs of the workspace, as `{N}gt`, `:tab N` and
`alt+N` count it. The **wanted place** of `:tabmove` is N for `:tabmove N` (with 0 as 1 and a
number past the last tab as the last), the last place for `:tabmove $` and `:tabmove` alone, and
the tab's place plus or minus N for `:tabmove +N` and `:tabmove -N`, stopped at either end.

### `:tabmove` on a tab in a split

1. As a Vimma user, `:tabmove N` on a tab in a split moves that tab alone. It leaves its split
   and becomes the tab at the wanted place; no other tab changes its order (question 1). In the
   example, `:tabmove 2` on Code gives Mail, Code, Calendar, Chat, and `:tabmove 1` gives Code,
   Mail, Calendar, Chat.
2. The split it left keeps its other panes. With two or more panes left they stay a split, with
   their places and sizes as after `break_pane`, and with the split's number and colour. With
   one pane left the split ends and that tab is a plain tab, as when `break_pane` leaves one
   pane (question 1).
3. The moved tab stays selected and is shown alone. A split that still has panes waits hidden,
   as it does when any key selects a tab outside it ([multiple-splits](multiple-splits.md),
   behaviour 2) (question 8).
4. A wanted place that is the tab's own place moves nothing and leaves the split as it is. The
   notice is `tab is tab 3 already`, as today.
5. A wanted place between two panes of a split puts the tab beside that split instead: after it
   when the tab moves right, before it when the tab moves left. This holds for the split the tab
   just left, when two or more of its panes remain, and for every other split. The tab never
   joins a split through `:tabmove` (question 4). With a split A, B, C and a tab D after it,
   `:tabmove` on C to B's place gives C, then the split A, B, then D.
6. `:tabmove +N` and `:tabmove -N` count from the tab's own place, not from the edge of its
   split. In the example, `:tabmove +1` on Calendar gives Mail, Code, Calendar, Chat.
7. The notice says where the tab is and that it left a split: `tab moved to 2, out of its split`
   (question 5). When behaviour 5 changed the place, the number is the place the tab has.
8. A key bound to `move_tab_to` does the same: with a count, `3` and the key is `:tabmove 3`;
   without one, the tab moves last (question 6).

### Moving a whole split

9. `:viewmove N` (`move_view_to`) moves the view on screen, a split with all its panes or a tab
   shown alone, so that it becomes view N of the workspace. Views are counted as in
   [next-view](next-view.md): a split is one view, and the status bar shows the number
   (`view 2/3`). `:viewmove $` and `:viewmove` alone move it last, `:viewmove +N` and
   `:viewmove -N` move it N views along, a number past the last view moves it last, and 0 means
   first (question 2). In the example, `:viewmove 1` on Code gives Calendar, Code, Mail, Chat,
   with the split whole.
10. The notice is `view moved to 1`, or `view is view 2 already`.
11. `move_view_to` has no default key. Bound to one in `config.toml`, a count is the view number,
    as a count before `next_view` is (question 6).
12. `move_view_left` and `move_view_right` move the view on screen one view left or right. They
    take the keys `ctrl+shift+pageup` and `ctrl+shift+pagedown`, so both keys do what they do
    today: a split moves whole, and a tab shown alone moves one place (question 3).
13. `move_tab_left` and `move_tab_right` move only the tab, as `:tabmove -1` and `:tabmove +1`
    do, and have no default key (question 3).

### Unchanged

14. A tab outside every split moves as today, to every target, with the notice `tab moved to 3`.
15. Pinned tabs stay before the others, a place inside a Firefox tab group puts the tab beside
    the group, and other workspaces' tabs are not counted, as today.
16. `break_pane` (`ctrl+b x`, `ctrl+b !`) still takes a pane out without moving it further: its
    tab goes right after the split ([pane-order](pane-order.md), decision 12). The swap keys
    still change the order of panes inside a split.
17. An agent's keys (`vimma_keys`) **must not** run `move_tab_to`, `move_tab_left`,
    `move_tab_right` or any of the three view move actions (question 7).

## Research

Checked against Firefox 162.0.2 (`surfer.json`), in the engine tree under
`browser/components/tabbrowser/`.

- **Every programmatic move takes the wrapper.** `moveTabTo` (`Tabbrowser.sys.mjs:8154-8215`)
  replaces a tab in a split with its wrapper: "When asked to move a tab in a splitview, move the
  entire wrapper instead" (8186-8189). `#moveTabNextTo` (8290-8351), which `moveTabBefore` and
  `moveTabAfter` call, retargets a move next to a split's tab to the wrapper unless the moved
  tab is in a split itself (8334-8338), so a tab from outside always lands beside a split, never
  in it.
- **The move keys take the wrapper.** Tabbrowser's key handler calls `moveTabBackward` and
  `moveTabForward` for `ctrl+shift+pageup` and `ctrl+shift+pagedown` (9380-9395). Both move
  `selectedTab.splitview || selectedTab` (8747-8787, 8798-8838) past the next visible tab or
  split. Their doc comment says so: "Moves the selected tab, or the split view holding it, one
  position".
- **Dragging takes the wrapper.** A drag that starts on a tab of a split drags the wrapper
  (`content/drag-and-drop.mjs:96-98`, `tab = tab.splitview`), and the drop place of a drag over
  a split's tab is the wrapper's (`_getDropIndex`, 995-997). Firefox therefore has no gesture
  that drags one tab out of a split, and none that drops a tab into one.
- **How one tab leaves a split in Firefox.** Only by ending the split: "Separate Split View"
  (`splitViewCmd_separateTabs`, `Tabbrowser.sys.mjs:10362-10365`) calls the wrapper's
  `unsplitTabs`, which moves every tab out to the wrapper's place
  (`content/tabsplitview.mjs:397-430`); closing one of two tabs does the same for the one that
  is left (`tabsplitview.mjs:184-192`). Firefox's split holds two tabs, so "take one out" and
  "end the split" are one operation there. Vimma's splits hold more, so they are two.
- **A tab joins a split only by command.** `context_moveTabToSplitView`
  (`content/tab-context-menu.js:818`) and `addTabSplitView` (`Tabbrowser.sys.mjs:4185`) make or
  extend a split; no move does.

Vimma's code, read at `main` (709d5862):

- `moveTabTo` in `src/browser/base/content/vimma/host/tab-ops.mts` moves
  `selected.splitview ?? selected` with `gBrowser.moveTabBefore` or `moveTabAfter`, and asks
  core's `tabMoveTarget` (`packages/vimma-core/src/workspaces/tabs.ts`) for the target with the
  split as a block from `first` to `last`. A target inside the block returns null, which the
  host reports as `tab is tab N already`. A target in another split or a tab group is replaced
  by that split's wrapper or the group.
- `moveTab` in `host/browser-ops.mts` runs `tab.move_left` and `tab.move_right` through
  Firefox's `moveTabBackward` and `moveTabForward`, so they move the wrapper.
  [pane-order](pane-order.md) kept that on purpose (behaviour 15, decision 10).
- `PaneView.release(tab)` in `src/browser/base/content/vimma/split/PaneView.mts` closes the pane
  that shows a tab and keeps the tab open, wherever focus is. `WindowWorkspaces.moveTab` already
  uses it for a tab that leaves its workspace. After it, reconcile puts the tab right after the
  block ([pane-order](pane-order.md), decision 12), and a split with one pane left ends.
- `viewsOf` and `viewOfTab` in `packages/vimma-core/src/workspaces/views.ts` give the
  workspace's views and the view of a tab; `PaneView.splitNumbersOf` gives each tab's split.
- `AGENT_KEY_ACTIONS` in `packages/vimma-core/src/agent/agent-keys.ts` is a list of allowed
  action ids, and holds no `tab.` action. `REASONS` in the same file gives every id that starts
  with `tab.` the refusal reason. `vimma_keys` is parsed over the default keymap, and the
  command line (`command.open`, `cmdline.run`) is refused, so an agent reaches no `:` command.
- The control protocol has no command that moves a tab. `send-keys` in the full role types keys
  as the user would, so a script that sends `:tabmove 2` gets whatever `:tabmove` does.
- `packages/vimma-core/src/keys/cmdline.ts` takes `!` only inside one subcommand word
  (`:bookmarks export!`). No command has a `!` form of its name.

Other tools:

- Neovim 0.12.6, `:help :tabmove`: `:tabm[ove] [N]` is "Move the current tabpage to after
  tabpage N", and a move to the tab page's own place has "no effect". A tab page holds windows
  and moves whole. No command moves one window to a numbered place among the tab pages;
  `CTRL-W T` is "Move the current window to a new tabpage" (`:help CTRL-W_T`). Vim's tab page is
  a view in [next-view](next-view.md)'s terms.
- tmux 3.8, `man tmux`: `move-window` and `swap-window` move a window with all its panes, and
  `break-pane` takes a pane out to a new window, with `-t` naming where that window goes. tmux
  therefore has both moves, under two names.

Not checked: whether `moveTabBefore` on a tab in the same tick as `PaneView.release` leaves
Firefox's wrapper and Vimma's pane tree agreeing. Delivery 1's first mochitest covers it.

## Design

1. **Core plans the move; the host takes the pane out first.** `tabMoveTarget` gains the
   workspace's tabs with the split of each, and returns the tab to move next to and the side,
   for a single tab. The host calls `PaneView.release(tab)` and then one `gBrowser.moveTabBefore`
   or `moveTabAfter`, because `release` is the path a tab already takes when it leaves a split
   for another workspace, and a tab outside every split is moved by Firefox without retargeting
   (Research). The target is worked out from the order before the release, so that `+N` and `-N`
   do not depend on where reconcile parks a tab that has just left.
2. **A tab never ends between two panes.** A split's tabs are one run in the tab order
   ([pane-order](pane-order.md), behaviour 1), and Firefox keeps a wrapper's tabs together, so a
   place between two panes does not exist for a tab outside the split. The tab goes to the
   split's edge in the direction it moved, which is what `:tabmove` does today for another
   split, so that one rule covers the split it left and every other.
3. **The view moves reuse the view model.** `move_view_to`, `move_view_left` and
   `move_view_right` take the view of the selected tab from `viewsOf` and move the split's
   wrapper, or the lone tab, with the same `gBrowser` calls as today's block move, because that
   code and its tests already exist and only the counting changes from tabs to views.
4. **The view move ids stay under `tab.`** (`tab.move_view_to`, `tab.move_view_left`,
   `tab.move_view_right`), so that the agent's key list refuses them with the `tab.` reason and
   no security rule changes, as [next-view](next-view.md) decision 7 did for the other view
   actions.
5. **No pref and no config key.** The change is the meaning of one command, and a setting that
   restores the old meaning would keep two behaviours to document and test, so a user who wants
   the whole split moved uses `:viewmove`.
6. **No feature flag.** Each delivery is complete by itself, so `main` stays releasable without
   one.

## Security and privacy

No new surface. The actions reorder tabs of the user's own workspace, which `:tabmove` and the
move keys already do; they read no page content and add no control-protocol command. An agent's
`vimma_keys` cannot run them: none is in `AGENT_KEY_ACTIONS`, and a test names each id
(behaviour 17).

## Tests

Written first and seen to fail.

Vitest, `packages/vimma-core/test/tabs.test.ts`:

- `a tab in a split moves alone to the wanted place` (1).
- `the tab's own place is null` (4).
- `a place between two panes is the split's edge in the direction of the move` (5), for the
  split the tab left and for another split.
- `a split of two leaves no block to step around` (1, 2).
- `relative moves count from the tab's own place` (6).
- A property test: for every order, split layout and target, the tabs of each remaining split
  stay next to each other, and no tab but the moved one changes its order.

Vitest, `views.test.ts`: `viewMoveTarget moves a view to a view number, along, or last` and
`the view's own number is null` (9, 10). `cmdline.test.ts`: `:viewmove` takes what `:tabmove`
takes, and refuses the rest (9). `agent-keys.test.ts`: `the tab and view move actions are not
agent key actions` (17). `actions.test.ts`, `snapshot.test.ts` and the generated docs for the
new actions and the moved keys (11, 12, 13).

Mochitest, `tests/browser/browser_vimma_tab_move.ts`, with tabs `t1` to `t4` and a split of
`t2` and `t3`:

- `a_tab_in_a_split_moves_alone`: `:tabmove 2` on `t3` gives `t1`, `t3`, `t2`, `t4`; neither is
  in a split, and `t3` is selected and shown alone (1, 2, 3).
- `a_split_of_three_keeps_two_panes`: the moved tab is out, the other two are one split with
  their sizes, and the split is hidden (2, 3).
- `a_place_between_panes_is_beside_the_split` (5).
- `the_own_place_keeps_the_split` (4).
- `the_notice_says_the_tab_left_its_split` (7).
- `a_bound_key_takes_a_count`, on a tab in a split (8).
- `viewmove_moves_the_split_whole`, `viewmove_counts_views` and `viewmove_on_a_lone_tab` (9, 10).
- `the_move_keys_still_move_the_split` and `move_tab_right_moves_one_tab` (12, 13).
- The existing `a_split_moves_as_one_block` becomes a `:viewmove` test, because the behaviour it
  checks moves to that command; the commit body says so.

e2e, `tests/e2e/scenarios/tabmove-one-tab.json`: fixture pages as in the Problem's example,
`:tabmove 2` on the split's second pane and `:viewmove 1` on a second split, with `state`
assertions and one screenshot of the tab line and the notice.

## Docs and changelog

- `docs/guide.md`: the `:tabmove N` paragraph and its row in the command table, a `:viewmove`
  paragraph and row, the rows for `ctrl+shift+pageup` and `ctrl+shift+pagedown`, and a sentence
  under "Split panes" on taking a pane out to a place.
- `docs/bindings.md`, `docs/bindings.json`, `docs/config.md` and `defaults.toml` regenerated
  (`npm run gen-docs`), and the `ctrl+b ?` overlay's snapshot.
- [pane-order](pane-order.md): `(Since changed: …)` notes at behaviour 15 and decision 10, and
  [next-view](next-view.md): one at decision 2, which lists `:tabmove N` among the tab numbers.
- Changelog, from the commit subjects: "feat(tabs): :tabmove moves only the tab out of a split"
  and "feat(tabs): :viewmove moves a split whole".

## Delivery

1. `:tabmove` and `move_tab_to` move one tab (behaviours 1 to 8), with core's target, the host
   change, the notice, the tests above and the guide.
2. `move_view_to` and `:viewmove` (behaviours 9 to 11). A keymap change (a new action), so it
   goes alone, with a screenshot of the `ctrl+b ?` overlay. It merges before or with delivery 1
   reaching a release, so that no release lacks a way to move a split to a numbered place.
3. `move_view_left` and `move_view_right` take `ctrl+shift+pageup` and `ctrl+shift+pagedown`,
   and `move_tab_left` and `move_tab_right` move one tab (behaviours 12 and 13). A default-key
   change, so it goes alone.

## Open questions

1. **What `:tabmove` moves for a tab in a split.** (a) Only that tab: it leaves the split and
   becomes tab N; two or more panes left stay a split, and one pane left is a plain tab. (b) The
   whole split, as today, and the notice for a place inside the split names the key that takes
   the pane out. (c) Only that tab for a place outside its split, and a swap of panes for a place
   inside it, so that the tab stays in the split. **Recommendation: (a)**, because the tab line,
   `{N}gt` and `alt+N` count a pane as a tab, so "this tab becomes tab N" is what the command
   says and what the number on screen promises; (b) keeps a command that does nothing for some
   numbers, and (c) gives one command two effects that the user must predict from the number.
2. **How a whole split moves to a numbered place.** (a) `:tabmove! N`, with tab numbers as
   today. (b) A new action `move_view_to` with the command `:viewmove N`, counting views as
   [next-view](next-view.md) does. (c) No command: only the keys of question 3 move a split, one
   place at a time. **Recommendation: (b)**, because a split is several tabs and cannot "become
   tab N", while "become view N" is exact and the status bar already shows the view's number;
   (a) adds the first `!` command name and keeps a number that means two things, and (c) makes a
   long move many key presses.
3. **What `ctrl+shift+pageup` and `ctrl+shift+pagedown` do for a tab in a split.** (a) No
   change: `move_tab_left` and `move_tab_right` keep moving the whole split, as Firefox's keys
   do. (b) They move only the tab, as `:tabmove -1` and `:tabmove +1`. (c) New actions
   `move_view_left` and `move_view_right` take the two keys, so the keys do what they do today,
   and `move_tab_left` and `move_tab_right` move only the tab and have no default key.
   **Recommendation: (c)**, because no key changes what it does, each action's name then says
   what it moves, and `move_tab_right` agrees with `:tabmove +1`; (a) leaves an action named
   for a tab that moves a split, and (b) makes a key that is pressed several times in a row end
   a split on its first press.
4. **A place inside another split.** (a) The tab goes beside that split, as today. (b) The tab
   joins that split as a pane. (c) The tab goes beside it, and a separate command joins a tab to
   a split by number. **Recommendation: (a)**, because a tab number names a place in a row while
   a split's panes are laid out in two directions, so the number does not say where the new pane
   goes; joining also changes what the window shows and can be refused by `[panes] max`. Marking
   the tab in the side panel already joins it, and Firefox never joins through a move either
   (Research).
5. **The notice.** (a) `tab moved to 2, out of its split` when the tab left a split, and
   `tab moved to 2` otherwise. (b) `tab moved to 2` in both cases. (c) As (a), and a move to the
   tab's own place in a split says `tab is tab 3 already, in its split` in place of
   `tab is tab 3 already`. **Recommendation: (a)**, because leaving the split changes what the
   window shows and the notice is the only place that says why; (c) adds words to a notice whose
   case is already plain from the screen.
6. **A count before `move_tab_to`.** (a) The count is a tab number and moves only the tab, as
   `:tabmove N`; a count before `move_view_to` is a view number. (b) The key keeps moving the
   whole split, and only the typed command moves one tab. **Recommendation: (a)**, because a key
   bound to an action and the command of that action then always do the same thing.
7. **Agents and the control socket.** (a) No change: the moved and new actions stay out of
   `AGENT_KEY_ACTIONS`, a test names their ids, and the control protocol gains no command. (b) A
   control-protocol command for the full role that moves a tab or a view by number.
   **Recommendation: (a)**, because an agent's keys act on its own tab and never reorder the
   user's, and a script in the full role can already send the command's keys; (b) can follow if
   scripts need it.
8. **What the window shows after a tab leaves its split through `:tabmove`.** (a) The moved tab,
   selected and alone; a split that still has panes waits hidden. (b) The split stays on screen
   with focus on a remaining pane, and the moved tab is not shown. **Recommendation: (a)**,
   because `:tabmove` keeps the moved tab selected today, as Vim's does, and the tab line then shows
   the selected tab at its new number; (b) is what `break_pane` is for.
