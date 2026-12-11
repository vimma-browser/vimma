# Spec: pane-order

Status: draft · Area: core (`packages/vimma-core/src/panes/splitplan.ts`, `panes.ts`,
`keys/actions.ts`), host (`split/PaneView.mjs`, `host/pane-ops.mjs`) · Upstream patches: none · ADR:
none

Issue: [#2184](https://github.com/vimma-browser/vimma/issues/2184)

## Summary

The tabs of a split sit in the tab strip in the order their panes have on screen, so `gt`,
`ctrl+tab`, `alt+1..8`, the tab line and the side panel walk a split the way the eye reads it.
Today they sit in the order the panes were made, and the next tab can be a pane on the far side
of the window. Two actions, `pane.next` and `pane.previous`, move focus through the panes in the
same order.

## Problem

A split's tabs are one contiguous block in the tab strip, kept there by Firefox's
`<tab-split-view-wrapper>` (m4-split-panes, "Tab-strip order"). Inside that block the tabs are in
the order they joined: `PaneView`'s `#membership` adds a new pane's tab with `wrapper.addTabs`
(`src/browser/base/content/vimma/split/PaneView.mjs`), and Firefox's `addTabs` appends it
(Research). Nothing moves a tab inside the block afterwards.

The tab keys count through Firefox's visible tabs in strip order (`selectableTabs` and
`selectTab` in `host/tab-ops.mjs`), so in a split they follow creation order, not the screen:

- Panes `A | B`, focus on `A`, `ctrl+b v` (split right). The screen shows `A | C | B`. The strip
  holds `A B C`, so `gt` from `A` goes to `B`, the pane on the far right, and then back to `C`
  in the middle.
- Panes `A | B`, `ctrl+b shift+l` on `A` (swap right). The screen shows `B | A`; the strip still
  holds `A B`, and `alt+1` selects the pane on the right.

The rest of Vimma already uses the screen's order. `leaves()` in
`packages/vimma-core/src/panes/panes.ts` returns the panes in reading order, and the status
bar's `pane 2/3` (`paneStatus` in `host/VimmaHost.sys.mjs`), the `Tab`-key order of the panels
(`PaneView`'s `#order`) and each pane's accessible name (`pane 2 of 3`) all come from it. The
tab strip is the one place that disagrees.

There is also no key that moves focus to the next pane whatever its direction. The pane focus
keys are directional (`ctrl+b h j k l`, `ctrl+w h j k l`), and tmux's `ctrl+b o` and Vim's
`ctrl+w w` have no counterpart.

## Behaviour

"Reading order" below is the order of `leaves()`: the pane tree walked depth first, each split's
children left to right or top to bottom. It is the order the status bar's `pane n/m` counts in.
"The block" is the split's tabs in the tab strip.

### Tab order follows the screen

1. As a Vimma user in a split, the tabs of the block **must** be in reading order after every
   change to the split. `gt` / `gT`, `ctrl+tab` / `ctrl+shift+tab`, `ctrl+b n` / `ctrl+b p`,
   `{N}gt`, `:tab N`, `ctrl+b 1..9` and `alt+1..8` therefore visit the panes in the order
   `pane n/m` counts them, and the tab line and the side panel list them in that order.
2. **Split.** A new pane (`ctrl+b v`, `ctrl+b -`, `ctrl+b enter`) puts its tab in the block right
   after the tab of the pane it was split from. `A | B`, split right on `A`: the strip holds
   `A C B`.
3. **Swap.** `ctrl+b shift+h j k l` (`ctrl+w H J K L`) exchanges the two tabs' places in the
   block as it exchanges the panes. `A | B`, swap right on `A`: the strip holds `B A`.
4. **Layout.** A layout preset (`ctrl+b space`, `:layout name`) that changes the panes' reading
   order changes the block to match; one that keeps the order moves no tab.
5. **Closing a pane.** `ctrl+b x` takes the pane's tab out of the block; the tabs that stay keep
   their order. Closing the tab itself (`x`, `ctrl+b shift+x`) does the same.
6. **A tab that joins.** A tab shown in a pane from outside the split (the side panel's marks, a
   pick with `[panes] new_tab = "pane"`) takes the place in the block that its pane has in
   reading order. A tab that replaces a pane's tab takes that tab's place.
7. **A tab that leaves** sits right outside the block, never inside it. Which side is open
   question 4.
8. **Zoom and resize** move no tab: neither changes the reading order.
9. **Tabs outside the split keep their numbers.** Reordering moves tabs only inside the block.
   The block's place in the strip and its length do not change, so no other tab's `alt+N` number
   changes when panes are split, swapped or rearranged.
10. **Several splits.** Each of the workspace's splits keeps its own block in its own reading
    order. A split that is not shown is put in order when it is shown, at the latest; changing
    one split never moves a tab of another.
11. **Other workspaces.** A split parked with a workspace that is not shown is put in order when
    that workspace is shown. No tab of a workspace that is not shown moves.
12. **Pinned tabs** are unaffected. A pinned tab cannot be in a split (Vimma unpins a tab before
    it joins, `docs/limits.md`, "Panes"), and no tab moves across the pinned tabs' boundary.
13. **Session restore.** After a restart, each restored split's block is in reading order. A
    session saved by a version without this rule is put in order once, when its split is first
    laid out.
14. **A split made outside Vimma** (Firefox's own split view, an extension) is adopted as a row
    in its strip order, as today, so it is already in reading order.
15. **Moving the tab** (`ctrl+shift+pageup` / `ctrl+shift+pagedown`) on a tab of a split moves
    the whole block, as today, and never changes the order inside it. The swap keys do that.

### Pane cycling (open question 2)

16. `pane.next` moves focus to the next pane in reading order and `pane.previous` to the one
    before, both wrapping, with the effects of a pane focus key: the pane's page gets focus, the
    pane becomes the most recently used, and a zoom ends. With one pane they do nothing.
17. A count repeats the move: `3` before a key bound to `pane.next` moves three panes on.
18. Neither action has a default key. `config.toml` binds them, for example
    `next_pane = ["prefix+o"]` under `[keys]` and `"<C-w>w" = "pane.next"` under `[modal.normal]`.
19. An agent's keys (`vimma_keys`) **must not** run either action, as with every pane action.

## Research

Checked against Firefox 162.0 (`surfer.json`), in the engine tree.

- `browser/components/tabbrowser/content/tabsplitview.mjs:348-367`, `addTabs`: each tab is pushed
  to the wrapper's private `#tabs` list and handed to `gBrowser.moveTabToSplitView`, which
  appends it to the wrapper (`Tabbrowser.sys.mjs:8394-8418`: `appendChild`, or `insertBefore`
  only for `indexOfReplacedTab`, which `replaceTab` alone passes). A tab that joins is therefore
  always last in the block.
- The same file, `get tabs` (211-213), returns the wrapper's children in DOM order, and
  `gBrowser.tabs` and `visibleTabs` read the same DOM. The private `#tabs` list (57) is separate:
  `#activate` passes it to `gBrowser.showSplitViewPanels` (254-256), which sets the panels' order
  (`Tabbrowser.sys.mjs:4255-4268`). Vimma already orders the panels itself (`PaneView`'s
  `#order`), since Firefox orders only two.
- A tab can move inside its wrapper. `reverseTabs` (457-462) calls
  `gBrowser.moveTabBefore(secondTab, firstTab)`; `#moveTabNextTo`
  (`Tabbrowser.sys.mjs:8290-8362`) retargets to the wrapper only when the moved tab is outside
  it (`targetElement?.splitview && !element.splitview`), and the tab container's `insertBefore`
  is `node.before(tab)` (`content/tabs.mjs:1345-1358`), which works for a node inside a wrapper.
  `#handleTabMove` (8590-8605) then sends `TabMove` for every tab of the wrapper, because
  `shouldMoveAllTabsAtOnce` is true outside `reverseTabs`. The wrapper's `MutationObserver`
  (160-198) fires `SplitViewTabChange` on any child change. This path was read, not run: whether
  `moveTabBefore` between two tabs of one wrapper of three or more leaves the wrapper usable
  (its `#tabs` list keeps the old order) is the first thing the implementation tests.
- Every other way to move a tab moves the whole wrapper: `moveTabTo`
  (`Tabbrowser.sys.mjs:8154-8215`, "move the entire wrapper instead"), which the extension API's
  `tabs.move` reaches, and `moveTabForward` / `moveTabBackward` (8747, 8798), which Vimma's
  `tab.move_left` / `tab.move_right` call (`host/browser-ops.mjs`, `moveTab`). The tab strip is
  hidden in Vimma, so tabs are not dragged. Nothing but Vimma's own reconcile changes the order
  inside the block.
- `unsplitTabs` (397-430) moves the wrapper's tabs out in their DOM order to the wrapper's place.
  `PaneView`'s rebuild for a leaving tab (ADR-013) then calls
  `addTabSplitView(all, { insertBefore: all[0] })` with the kept tabs first. Read from the code,
  not run: a tab that leaves ends before the block when it was the block's first tab, and after
  it otherwise.
- Session store. `TabState.sys.mjs:196-197` saves each tab's `splitViewId`, and
  `SessionStore.sys.mjs:6031-6035` saves each wrapper's `state`, which is its id and tab count
  only (`tabsplitview.mjs:101-106`). The order inside a split is saved as the tabs' order in the
  window's tab list and nowhere else. On restore, `Tabbrowser.sys.mjs:5214-5221` collects the
  tabs with one `splitViewId` in that order and builds the wrapper when the last one arrives. A
  block in reading order is therefore restored in reading order, with no Vimma data added.
  Vimma's pane tree is saved separately, in the window's custom value
  (`workspaces/WindowWorkspaces.sys.mjs`, `setCustomWindowValue`), and names tabs by id, so it
  does not depend on strip order.
- Vimma's side. `planSplit` (`packages/vimma-core/src/panes/splitplan.ts`) already computes the
  fewest `moveBefore` steps that put the panels in reading order (`moves`), from `members`, the
  wrapper's tabs in panel order. `#keepLazy` and `#use` rebuild a hidden split's wrapper from
  `leaves()`, so those rebuilds are in reading order already. The tab line, the status bar and
  the side panel repaint on `TabMove` (`ui/tabline.mjs`, `ui/statusbar.mjs`, `ui/side-panel.mjs`).
- tmux 3.8, checked by running it: after `split-window -h` twice from pane 0 and
  `split-window -v` on pane 0, `list-panes` numbers the panes top left 0, bottom left 1, middle 2,
  right 3. tmux's pane index, which `select-pane -t :.+` (`ctrl+b o`) cycles, follows the layout
  tree, not rows across the window.
- `AGENT_KEY_ACTIONS` (`packages/vimma-core/src/agent/agent-keys.ts`) is a list of allowed
  actions, so a new action is refused to agents unless it is added there.

## Design

`planSplit` gains the strip moves next to the panel moves, and `PaneView` applies them inside
`reconcile`, where the `reconciling` flag already keeps Vimma's own `TabMove` and
`SplitViewTabChange` events from being read as outside changes.

1. **The block is in reading order, enforced by reconcile.** Reconcile is the one place where
   Firefox is made to match the pane tree, and it runs after every split, swap, layout change,
   close, join, restore and adoption, so one rule there covers every case in Behaviour without a
   list of call sites. Rejected: reordering in each pane operation, because a new operation would
   have to remember it; and leaving the strip alone while teaching `gt` to skip around, because
   the tab line, the side panel and `alt+N` would still show creation order.
2. **Core plans the moves.** `SplitGroupState` gains `strip`, the wrapper's tabs in tab-strip
   order, and `SplitPlan` gains `strip`, a `MoveBefore[]` from the existing `moves` function, so
   the ordering logic stays pure and is unit tested, and a reconcile with nothing to change moves
   nothing (it stays idempotent). The host only applies the list.
3. **Tabs move in place, with the rebuild as the fallback.** `PaneView` applies each step with
   `gBrowser.moveTabBefore(tab, before)` between tabs of the same wrapper, because it changes
   nothing but the order and keeps the wrapper, its id and its panels. If the contract test shows
   that Firefox's wrapper misbehaves afterwards (Research), reconcile rebuilds the wrapper from
   `leaves()` instead, as it already does when a tab leaves (ADR-013). Rejected: always
   rebuilding, because a rebuild on every swap fires more events and gives the wrapper a new
   identity for no gain when the move works.
4. **The block does not move.** Only the order inside it changes, so that tabs outside the split
   keep their `alt+N` numbers and a split stays where the user left it among the other tabs.
5. **Hidden and parked splits are ordered when shown.** A split that is not on screen has no
   reconcile of its own, and moving tabs of a workspace that is not shown would touch hidden tabs
   for nothing, so the order is applied by the reconcile that shows it. Their rebuilds
   (`#keepLazy`, `#use`) already build from `leaves()`.
6. **No session data is added.** Firefox saves the order inside a split as tab order (Research),
   so a block in reading order restores in reading order. An older session converges on its
   first reconcile, so no migration step is needed.
7. **`alt+N` follows the screen.** After a swap the tab's number inside the block changes with
   its pane, because a number that names the same position on screen is easier to predict than
   one that names the order of creation, which nothing on screen shows. Tabs outside the block
   are not renumbered (decision 4).
8. **Pane cycling is two core actions with no default key.** `cyclePane(panes, step)` in
   `panes.ts` returns the tree with focus on the pane `step` places on in `leaves()`, wrapping,
   through the existing `focusPane`, so it shares the focus keys' MRU and zoom rules. The actions
   ship unbound because the tab keys already walk the panes in order once the block is ordered,
   and a default key is a keymap change that can be made later without breaking anyone's config.
   Rejected: `ctrl+b o` and `ctrl+w w` as defaults now (open question 2).
9. **Agents cannot cycle panes.** `pane.next` and `pane.previous` stay out of
   `AGENT_KEY_ACTIONS`, since an agent's keys act on its own tab and every pane action is refused
   to it for the same reason (multiple-splits).
10. **Tab move keys keep moving the block.** `tab.move_left` and `tab.move_right` on a split's tab
    move the whole split, as Firefox does, because the swap keys already reorder panes and a
    second way to do it would let the strip and the tree disagree for a moment.

### Interaction with new-tab-in-split

[new-tab-in-split](new-tab-in-split.md) decision 3 puts a new tab shown alone right after the
split's tabs. It finds "the split's last tab" by position in `gBrowser.tabs` (`#placeBeside`), not
by pane, and `moveTabAfter` on any tab of a split moves past the wrapper, so it is correct for any
order inside the block and needs no change. The two rules fit together: the block is in reading
order, the new tab is the first tab after it, and `gT` from the new tab shows the split with
focus where it was. With `[panes] new_tab = "pane"` the new tab replaces the focused pane's tab
and takes its place in the block (behaviour 6).

## Security and privacy

No new surface. The change reorders tabs inside one split of one workspace: no tab changes
workspace or container, so workspace routing (`docs/security/02-workspace-routing.md`) is
unaffected. The two actions are refused to agents (decision 9), and the control socket's tab
list reports the same tabs in their new order.

## Tests

Written first and seen to fail.

- vitest, `packages/vimma-core/test/splitplan.test.ts`: `strip` is empty when the strip is in
  reading order; a split right of the first of two panes plans one move (`C` before `B`); a swap
  plans one move; a layout change plans the fewest moves; a tab that joins and one that leaves
  are planned for the membership after the change; a second plan after applying the first is
  empty.
- vitest, `packages/vimma-core/test/panes.test.ts`: `cyclePane` moves forward and back in
  `leaves()` order, wraps both ways, takes a step larger than the pane count, updates the MRU,
  ends a zoom, and returns the same tree for one pane.
- vitest, `packages/vimma-core/test/agent-keys.test.ts`: `pane.next` and `pane.previous` are not
  agent key actions.
- mochitest, `browser_vimma_split_contract.js`: moving a tab before another tab of the same
  three-tab wrapper keeps the wrapper, its tabs and its panels (the Firefox behaviour decision 3
  depends on).
- mochitest, new `browser_vimma_pane_order.js`, one task per behaviour:
  - `a_split_puts_the_new_tab_after_its_pane` (2), which also checks that `gt` visits the panes
    in `pane n/m` order (1);
  - `a_swap_exchanges_the_tabs_in_the_strip` (3) and
    `alt_n_follows_the_pane_after_a_swap_and_other_tabs_keep_their_numbers` (9);
  - `a_layout_preset_reorders_the_block` (4);
  - `closing_a_pane_keeps_the_others_in_order` (5);
  - `a_tab_that_joins_takes_its_panes_place` (6) and
    `a_tab_that_leaves_sits_beside_the_block` (7);
  - `zoom_and_resize_move_no_tab` (8);
  - `each_split_keeps_its_own_order` (10) and
    `a_parked_split_is_ordered_when_its_workspace_shows` (11);
  - `a_pinned_tab_stays_before_the_block` (12);
  - `an_adopted_split_is_already_in_order` (14);
  - `moving_the_tab_moves_the_whole_block` (15).
- mochitest, `browser_vimma_workspace_restore_splits.js`:
  `a_restored_split_is_in_reading_order`, from a session whose block is in reading order and
  from one whose block is not (13).
- mochitest, `browser_vimma_pane_focus.js`: `pane_next_and_previous_cycle_in_reading_order`, with
  a count and with one pane (16, 17); `browser_vimma_config.js`: the two actions bind from
  `config.toml` and have no default key (18).
- e2e: a baseline whose tab line or side panel shows a split made by splitting the first pane
  changes its tab order; each re-recorded baseline is named in the commit body with this reason.

## Docs and changelog

- `docs/guide.md`: the pane keys table (a line saying that the tab keys and `alt+N` visit a
  split's panes in screen order), "Tab line" and "Side panel" where they describe the order of a
  split's tabs, "Picking a tab during a split", and, with question 2, the two actions under the
  pane keys with the `config.toml` lines that bind them.
- `docs/specs/m4-split-panes.md` is frozen. Its "Tab-strip order" item gets
  `(Since changed: a split's tabs are kept in reading order in the tab strip; pane-order.)` in
  the pull request that implements behaviour 1, not before.
- `docs/bindings.md`, `docs/bindings.json` and `defaults.toml` are regenerated (`npm run
gen-docs`) by the pull request that adds the actions.
- The changelog lines come from the commit subjects.

## Delivery

Two pull requests, each complete by itself, so no `vimma.feature.*` flag is needed.

1. Tab order: `planSplit`'s `strip`, `PaneView` applying it, the contract test, the mochitests
   for behaviours 1 to 15, the guide and the note in m4-split-panes. No keymap change.
2. Pane cycling (if question 2 is answered yes): `cyclePane`, the two actions, their tests and
   the regenerated bindings docs. A keymap change, so it goes by itself.

## Open questions

1. **Should the tab strip follow screen order?** This changes what `gt`, `ctrl+tab` and `alt+N`
   do inside a split.
   - (a) Yes: the block is kept in reading order (behaviours 1 to 15). `alt+N` inside a split
     names a place on screen, so a swap changes which tab a number selects.
   - (b) No: the strip keeps creation order, and only pane cycling (question 2) follows the
     screen. `alt+N` never changes for a tab, but the tab line, the side panel and `gt` keep
     jumping across the window.

   Recommendation: (a). Every other pane surface already uses reading order, and nothing on
   screen shows creation order.

2. **Should there be a pane-cycle action, and with which default key?**
   - (a) `pane.next` and `pane.previous` with no default key (behaviours 16 to 19).
   - (b) The same, bound by default to `ctrl+b o` (tmux) and `ctrl+w w` / `ctrl+w W` (Vim); all
     three are free today. More discoverable, but `ctrl+b o` is the key the guide suggests for an
     extension command, and a default key is harder to take back than to add.
   - (c) No action: with question 1 answered (a), `gt` and `ctrl+tab` already walk the panes in
     order while focus is in the split.

   Recommendation: (a). The actions cost little and serve users who bring tmux or Vim habits;
   the default key can follow once the ordered tab keys have been used for a while.

3. **Which order is "screen order"?** The two differ only in nested splits. Example: `A | C`,
   then split down on `A`, gives `A` over `B` on the left and `C` on the right.
   - (a) Tree reading order, as `pane n/m` counts: `A`, `B`, `C`. One order for the status bar,
     the `Tab` key, accessible names, the strip and cycling; it is also tmux's pane order
     (Research).
   - (b) Geometric order, by each pane's top-left corner, rows first: `A`, `C`, `B`. Closer to
     reading a page, but a resize that moves a divider past another can change the order with no
     pane moving, and `pane n/m` would have to change with it or disagree.

   Recommendation: (a).

4. **Where does a tab go when it leaves a split?** (`ctrl+b x`, or its pane's tab replaced.)
   - (a) Always right after the block, where a new tab shown alone goes
     (new-tab-in-split decision 3). `gT` from it shows the split again. One `moveTabAfter` more.
   - (b) As today: before the block when it was the block's first tab, after it otherwise
     (Research; read from the code, not run).

   Recommendation: (a), because one rule for "a tab beside the split" is easier to predict.
