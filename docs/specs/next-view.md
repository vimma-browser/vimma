# Spec: next-view

Status: implemented (deliveries 1 to 3: the view actions, the status bar's view and the default
keys) · Area:
core (`packages/vimma-core/src/workspaces/views.ts` new, `keys/actions.ts`, `ui/statusbar.ts`,
`agent/agent-keys.ts`), host (`host/tab-ops.mts`, `host/pane-ops.mts`, `host/runners.mts`) ·
Upstream patches: none · ADR: none

Issue: [#2687](https://github.com/vimma-browser/vimma/issues/2687) (deliveries 1 to 3),
[#2747](https://github.com/vimma-browser/vimma/issues/2747) (keep tab and split
keys apart; answered by delivery 3)

## Summary

A workspace's tabs group into views: a tab shown alone is one view, and a split with all its
panes is one view. Three new actions move between views, so a split is one stop instead of one
stop per pane: `next_view`, `previous_view` and `select_view_1` to `select_view_9`. A user who
thinks of a split as a tmux window with panes can put them on `ctrl+b n`, `ctrl+b p` and
`ctrl+b 1` to `9`. The tab keys keep their meaning.

## Problem

Every tab key counts a pane of a split as a tab ([pane-order](pane-order.md), behaviour 1). A
workspace holds tabs `p1` and `p2`, each shown alone, and a split `p3 | p4`:

- `ctrl+b n` goes `p1`, `p2`, `p3`, `p4`, `p1`. The step from `p3` to `p4` changes nothing on
  screen but the focused pane, which `ctrl+b l` already does. A tmux user expects `n` to leave
  the split: tmux's `next-window` moves between windows and never between the panes of one
  (below, Research).
- With four splits of four panes each, the fourth split is tabs 13 to 16. Reaching it takes
  twelve presses of `ctrl+b n`, or knowing a tab number that changes whenever a pane is added to
  an earlier split. `ctrl+b 1` to `9` reach only the first three splits.
- `]s` and `[s` step between splits and `ctrl+b shift+s` picks one
  ([multiple-splits](multiple-splits.md), behaviours 7 and 8), but they skip every tab shown
  alone, so no key walks everything the window can show, one screen at a time.
- The tutorial and the guide teach tabs as tmux's windows ([tutor](tutor.md), lesson 6 and
  decision 26). That holds until a split exists; after it, one tmux window is several tabs.

## Behaviour

A **view** is what the window shows at one time: a tab shown alone, or a split with all its
panes. The views of a workspace are in tab order, a split standing where its tabs stand, and
are numbered from 1. In the example the views are `p1`, `p2` and `p3 | p4`, numbered 1 to 3.

1. As a Vimma user, `next_view` shows the next view and `previous_view` the one before. From the
   split `p3 | p4`, `next_view` shows `p1`; from `p1`, `previous_view` shows the split.
2. Both wrap: after the last view comes the first, and before the first the last. With one view
   they do nothing.
3. A view that is a tab shown alone is entered by selecting that tab.
4. A view that is a split is entered as the split was left: the same panes and sizes, the pane
   that had focus focused again, and a zoomed split still zoomed on the same pane. Its page has
   keyboard focus.
5. Leaving a split with a view action changes nothing in it. It waits hidden, as it does when
   any other key selects a tab outside it ([multiple-splits](multiple-splits.md), behaviour 2).
6. A count before `next_view` goes to that view: `3` then the key shows view 3, as `3gt` goes to
   tab 3. With fewer views than the count, nothing happens.
7. A count before `previous_view` goes back that many views, wrapping, as `3gT` goes back three
   tabs.
8. `select_view_1` to `select_view_9` show view 1 to 9. With fewer views than the number,
   nothing happens, as with `select_tab_1` to `select_tab_9`.
9. In a workspace without a split every view is one tab, so the view actions do what
   `next_tab`, `previous_tab` and `select_tab_N` do.
10. While the workspace has at least one split and a key is bound to a view action, the status
    bar shows `view 3/4` before `tab 5/9`: the view on screen and how many the workspace has.
    Otherwise the segment is absent.
11. The view actions have no default key (decision 11). `config.toml` binds them under
    `[keys]`, and each is a `:` command by its name (`:next_view`), as every action is. The
    guide shows the binding that makes the prefix keys work as in tmux:

    ```toml
    [keys]
    next_view = ["prefix+n"]
    previous_view = ["prefix+p"]
    next_tab = ["ctrl+tab", "ctrl+pagedown"]
    previous_tab = ["ctrl+shift+tab", "ctrl+pageup"]
    select_view_1 = ["prefix+1"]
    select_tab_1 = ["alt+1"]
    # ... and so on to select_view_9 and select_tab_9
    ```

    Listing `next_tab`'s other keys keeps them without the warning that a default's key was
    taken (`docs/guide.md`, "A default's key"). The guide also shows the binding that gives `gt`
    and `gT` Vim's meaning, with the count of behaviours 6 and 7:

    ```toml
    [modal.normal]
    "gt" = "tab.next_view"
    "gT" = "tab.previous_view"
    ```

    (Since changed: delivery 3 made `prefix+n`, `prefix+p` and `prefix+1` to `prefix+9` the view
    actions' default keys, as decision 11 planned once they had been in a release (0.1.36). The
    tab actions keep `ctrl+tab`, `ctrl+pagedown`, `ctrl+shift+tab`, `ctrl+pageup`, `alt+1` to
    `alt+8` (`meta+1` to `meta+8` on macOS), `gt` and `gT`, and `select_tab_9` has no default
    key, since `alt+9` is the last tab. The guide now shows the opposite binding, the prefix keys
    back on the tab actions.)

12. `ctrl+b ?` lists the view actions in the Tabs group after `select_tab_9`, as `(unbound)`
    until a key is bound. (Since changed: with delivery 3 they show their default keys.)
13. Views are counted within the workspace the window shows. Another workspace's tabs and splits
    are never a stop, and a workspace switch comes back to the view that workspace showed, as
    today. The private workspace and the agent workspace behave the same.
14. An agent's keys (`vimma_keys`) **must not** run a view action, as with every tab and pane
    action.

### Unchanged

15. `next_tab`, `previous_tab`, `select_tab_N`, `select_last_tab`, `gt`, `gT`, `{N}gt`,
    `:tab N`, `alt+1` to `alt+9`, `ctrl+tab`, the tab line and the side panel keep counting a
    pane as a tab (decisions 11 and 13).
16. `alternate_tab` (`ctrl+b ;`) still goes to the tab used before, which inside a split is the
    pane used before (decision 15).
17. `]s`, `[s` and `ctrl+b shift+s` still move between splits only, and a split's number (`S2`)
    stays the number it was given, which is not its view number.
18. The pane keys do not leave a view: `next_pane`, `zoom_next` and the focus keys stay inside
    the split on screen.

## Research

Vimma's code, read at `main` (5bc0256a3):

- **The tab keys walk Firefox's visible tabs.** `selectTab` in
  `src/browser/base/content/vimma/host/tab-ops.mts` takes `gBrowser.visibleTabs`
  (`selectableTabs`), which leaves out other workspaces' tabs, and `tabTarget` in
  `packages/vimma-core/src/workspaces/tabs.ts` picks the index: the next one wrapping, the
  count as an absolute tab for `tab.next`, a number of steps back for `tab.previous`.
- **A split's tabs are one run in the tab order.** They sit next to each other in the order of
  their panes ([pane-order](pane-order.md), behaviours 1 and 9), and a pinned tab cannot be in a
  split (behaviour 12), so the pinned tabs' boundary never cuts a split in two. A view's place
  is therefore the place of its first tab.
- **Which split a tab is in.** `splitOfTab` in `packages/vimma-core/src/panes/splits.ts`
  answers it from the workspace's `Splits`. After a restore, a split that is not on screen names
  a tab that has not loaded by its workspace uuid instead of its panel
  ([multiple-splits](multiple-splits.md), behaviour 10). How the host maps such a tab to its
  split was not read for this spec; delivery 1 covers it with a test.
- **Showing a split as it was left.** `showSplit` in
  `src/browser/base/content/vimma/host/pane-ops.mts` selects the tab of the split's focused pane
  (`splitFocusTab`), and the tab selection shows the split whole with its tree, sizes and zoom
  ([multiple-splits](multiple-splits.md), behaviour 2). `]s` and `[s` use it (`stepSplits`).
- **The status bar.** `paneText` in `packages/vimma-core/src/ui/statusbar.ts` builds `pane 2/3`,
  `S2 pane 2/3` and `split 3 hidden`; the bar has `tab 2/5` and nothing that counts views.
- **Agent keys.** `REASONS` in `packages/vimma-core/src/agent/agent-keys.ts` refuses actions by
  id prefix: `workspace.`, `window.`, `tab.`, `pane.` and others. An id under a new prefix is
  not covered by that list.
- **Keys.** `packages/vimma-core/src/config/defaults.ts` binds `next_tab` to `prefix+n`,
  `ctrl+tab` and `ctrl+pagedown`, `previous_tab` to `prefix+p`, `ctrl+shift+tab` and
  `ctrl+pageup`, and `select_tab_N` to `prefix+N` and `alt+N` (`meta+N` on macOS); `gt` and `gT`
  are normal-mode keys for `tab.next` and `tab.previous`.
- **A key bound by the user wins over a default's**, with a warning that names the keys the
  default action keeps (`docs/guide.md`, "A default's key").
- **Every action name is a `:` command** (`packages/vimma-core/src/keys/cmdline.ts`, the
  `ACTION_NAMES` candidates), and the key list shows an action without a key as `(unbound)`
  (`renderHelpText` in `packages/vimma-core/src/ui/help.ts`).

tmux 3.8, from its manual page (`man tmux`):

- `n` is "Change to the next window", `p` "Change to the previous window", `0 to 9` "Select
  windows 0 to 9", `l` "Move to the previously selected window", `'` "Prompt for a window index
  to select" and `w` "Choose the current window interactively". `o` and `;` move between the
  panes of the current window.
- `next-window` moves "to the next window in the session". Selecting a window shows it with the
  pane that was active in it; no window key changes a window's active pane.

Neovim 0.12.6, `:help tabpage`: "A tabpage holds one or more windows", `gt` goes "to the next
tabpage" and wraps, and `{count}gt` goes to tab page `{count}`. Vim's tab page is therefore a
view in this spec's sense, and Vim's window a pane.

No Firefox behaviour is involved beyond the tab selection that the tab keys and `]s` already
make, so nothing in the engine was read for this spec.

## Design

1. **A view is derived, not stored.** Core's `viewsOf(tabs)` takes the workspace's tabs in
   order, each with the number of its split or `null`, and returns the views: one per tab
   outside every split, and one per split at the place of its first tab. Nothing is saved,
   because tab order and the workspace's splits already hold everything a view is, and a stored
   list would have to follow every tab move, pane change and restore.
2. **New actions; the tab actions keep their meaning.** `next_tab` and the tab numbers are what
   `{N}gt`, `:tab N`, `:tabmove N`, `:sleep N`, the tab line and Firefox's `alt+N` count, so that
   one number means one tab everywhere. Rejected: a config key (`[panes] tab_keys = "views"`)
   that changes what `next_tab` does, because one action name would then mean two things, in the
   key list and in every user's config, and a user could not have both walks on different keys.
3. **Views are in tab order.** A view's number is its place among the workspace's views in tab
   order, so that the views read left to right as the tab line lists their tabs. Rejected:
   splits first by their `S` number, because a split's number is kept for its life and does not
   say where its tabs are.
4. **Entering a split restores it; it never picks a pane.** The host shows a split with
   `showSplit`, as `]s` does, so that the focused pane, the sizes and a zoom come back as they
   were left, since a view is the whole arrangement and tmux shows a window the same way.
   Rejected: focusing the first pane in reading order, or the last when arriving with
   `previous_view`, because the user would have to find their pane again after every visit.
5. **A count is a view number for `next_view` and a number of steps for `previous_view`.** This
   is what `{N}gt` and `{N}gT` do for tabs, so that one rule covers both pairs and views past the
   ninth can be reached by number. Rejected: a count as steps for both, because "go to view 12"
   would then have no key.
6. **A view past the last does nothing, without a notice.** `select_tab_N` and `{N}gt` behave so,
   and a key that sometimes shows a notice and sometimes moves is harder to learn than one that
   stays still. `:tab N` says `no tab N` because a typed command that does nothing reads as a
   typo; the view actions take no typed number.
7. **The ids stay under `tab.`** (`tab.next_view`, `tab.previous_view`, `tab.goto_view` with
   arguments 1 to 9), so that the agent's key allowlist refuses them through its existing `tab.`
   prefix and no security rule changes. Rejected: a new `view.` prefix, because a prefix that is
   missing from the refusal list would let an agent's `vimma_keys` change what the user's window
   shows. `agent-keys.test.ts` still names the three ids, so a later rename cannot pass
   unnoticed.
8. **The host reuses the tab selection.** A runner in `host/tab-ops.mts` builds the tab list from
   `selectableTabs` and the window's `Splits`, asks core for the target view, and then selects
   the lone tab or calls `showSplit`. No new way of showing a tab or a split is added, so that a
   view action cannot leave the window in a state the tab keys and `]s` cannot. (Since changed: the
   runner's function, `selectView`, is in `host/pane-ops.mts` beside `showSplit`, because
   `pane-ops` already imports `tab-ops` and the reverse import would make each import the other.
   `PaneView.splitNumbersOf` gives each tab's split, by its panel or, for a tab a restored split
   names before it loads, its uuid.)
9. **The tutorial keeps teaching the default keys.** Lesson 6 and the tmux table of decision 26
   in [tutor](tutor.md) describe the keys in force and show the tmux lines only while the keys
   are the defaults. Until delivery 3 changes the defaults, their text stays, and the Window
   row's "Different" column gains one sentence: a split's panes each count as a tab, and
   `next_view` can be bound to step over a split as one. The lesson's checks do not change,
   because they read tab selections, not key names. (Since changed: no sentence was added. By
   delivery 2 the lessons no longer compare with tmux ([tutor](tutor.md), decision 26, since
   changed), so the Window row is no longer shown, and delivery 3 had already taught the view
   keys in lesson 6.)
10. **No control-protocol change.** `state` already lists the tabs in order with the selected
    one and every split with its tabs, so a test or a script can work out the view on screen
    without a new field.

11. **No default key now; the prefix keys move to views later.** The view actions ship unbound,
    and the guide shows the opt-in binding (behaviour 11), because the actions can then be tried
    and corrected without touching a key anyone uses. Moving `ctrl+b n`, `ctrl+b p` and
    `ctrl+b 1` to `9` to views is delivery 3, a keymap pull request of its own once the actions
    have been in a release, so that the default change is a small, separate step with real use
    behind it. `ctrl+tab`, `alt+N`, `gt` and `{N}gt` stay on tabs then too. Rejected: moving the
    prefix keys with the actions, because `ctrl+b 4` would change meaning for every user with a
    split before anyone has used a view action. Rejected: never moving them, because the prefix
    would then never work as in tmux without a config edit.
12. **The name is "view".** The actions are `next_view`, `previous_view` and `select_view_N`,
    because the specs already call a split kept out of sight a hidden view, and the word is free
    in the guide. Rejected: "window", tmux's word, because Vimma's `close_window` and `window.*`
    actions mean the browser window, and one word would mean two things. Rejected: "screen",
    because it also means the monitor, and fullscreen.
13. **`gt`, `gT` and `{N}gt` stay on tabs.** `{N}gt`, `:tab N`, `alt+N`, `:tabmove N` and the tab
    line keep one number per tab, so that a number read from the tab line is the number `{N}gt`
    takes. The guide shows `"gt" = "tab.next_view"` and `"gT" = "tab.previous_view"` under
    `[modal.normal]` for a user who wants Vim's meaning, which costs nothing, since the count of
    `next_view` already works as `{N}gt`'s does (decision 5). Rejected: `gt` following views by
    default, as Vim's, because the tab line's numbers would then no longer match `{N}gt`, or the
    tab line would have to number views.
14. **The status bar shows `view n/m` only to users of views.** The segment shows while the
    workspace has a split and a key is bound to a view action (behaviour 10), so that a user can
    see which number `select_view_N` needs and users who do not use views see no change.
    Rejected: no segment, because the view number could then only be counted by hand. Rejected:
    the segment whenever the workspace has a split, because it is one more segment for everyone
    who uses splits and has no view key. Rejected for now: the tab line also separating views,
    because that is a visual design of its own; it can follow if view numbers prove hard to read
    from the bar alone.
    (Since changed: with the prefix keys on the view actions by delivery 3, the segment shows in
    every workspace with a split unless the user leaves all the view actions without a key. It
    stands before `tab 5/9` and gives way before the page title, and the tab line's drawing of
    the tab's place does not hide it, since the tab line numbers tabs, not views.)
15. **No `alternate_view`.** `alternate_tab` (`ctrl+b ;`) already returns to the view left
    whenever the last move was between views, so no action is added. Rejected for now: an
    `alternate_view` for the view shown before this one whatever happened inside the split
    since, tmux's `l`, because it needs a most-recently-used order per view that nothing keeps
    today. It can be added when the view actions are in use and the gap is felt.

## Security and privacy

No new surface. The actions select a tab of the user's own workspace, which the tab keys
already do; they read no page content and add no control-protocol command. They are refused for
an agent's `vimma_keys` by the `tab.` prefix (decision 7), and a test names them.

## Tests

Written first and seen to fail.

Vitest, `packages/vimma-core/test/views.test.ts`:

- `viewsOf gives one view per lone tab and one per split, in tab order` (the definition, 1).
- `viewsOf places a split at its first tab` (the definition).
- `viewTarget steps forward and back and wraps` (1, 2).
- `viewTarget with one view returns null` (2).
- `a count before next is a view number, and past the last is null` (6).
- `a count before previous steps back and wraps` (7).
- `goto_view N is view N, or null past the last` (8).
- `without a split the view target is the tab target` (9), as a property test against
  `tabTarget`.

Vitest, `statusbar.test.ts`: `the view segment shows with a split and a bound view key`, and
`no view segment without a split, or without a bound key` (10). `actions.test.ts`,
`snapshot.test.ts` and the generated docs: the actions, without default keys, and the key list's
snapshot (11, 12). `agent-keys.test.ts`: `the view actions are not agent key actions` (14).

Mochitest, `tests/browser/browser_vimma_views.ts`, tabs `p1`, `p2` and a split `p3 | p4`, the
view actions bound in the test's config:

- `next_view_makes_a_split_one_stop`: from `p1`, three presses select `p2`, a tab of the split,
  then `p1` (1, 2, 3).
- `previous_view_wraps_into_the_split` (1, 2).
- `a_split_comes_back_with_its_focused_pane`: focus `p4`, leave, come back: `p4` is selected
  and its page has focus (4, 5).
- `a_zoomed_split_comes_back_zoomed` (4).
- `a_count_and_select_view_N`: `3` then the key, and `select_view_3`, show the split; view 4
  does nothing (6, 7, 8).
- `two_splits_and_lone_tabs_between_them`: the walk visits each split once (1).
- `a_restored_split_that_has_not_loaded_is_one_view`: after a session restore with the split
  hidden (Research, "Which split a tab is in").
- `views_stay_in_the_workspace`: a second workspace's split is never a stop (13).
- `the_tab_keys_still_walk_the_panes`: `ctrl+b n` from `p3` selects `p4` (15).
- `the_status_bar_counts_views` (10).
- `gt_bound_to_next_view_takes_a_count`: with `"gt" = "tab.next_view"` under `[modal.normal]`,
  `gt` steps over the split and `3gt` shows view 3 (11).

e2e, `tests/e2e/scenarios/issue-2687-next-view.json`: fixture pages as above with the opt-in
binding of behaviour 11 in the scenario's config, `ctrl+b n` four times with `state`
assertions, `ctrl+b 3`, and one screenshot of the status bar on the split.

## Docs and changelog

- `docs/guide.md`: a row for the view actions in the tab keys table, the opt-in bindings of
  behaviour 11 (the prefix keys, and `gt` and `gT`) under "Split panes", and the `view n/m`
  segment in the status bar's description.
- `docs/bindings.md`, `docs/bindings.json`, `docs/config.md` and `defaults.toml` regenerated
  (`npm run gen-docs`), and the `ctrl+b ?` overlay's snapshot.
- [tutor](tutor.md): a `(Since changed: …)` note at decision 26 for the added sentence.
- Changelog, from the commit subject: "feat(tabs): next_view and previous_view step over a split
  as one stop".

## Delivery

1. Core and host: `views.ts`, the three actions without default keys, the runner, the vitest
   and mochitest files, the e2e scenario, the guide and the regenerated bindings docs. A keymap
   change (new actions), so it goes alone, with a screenshot of the `ctrl+b ?` overlay.
2. The status bar's `view n/m` segment and the tutorial's sentence, with their tests and
   screenshots in the Omarchy theme and a stock theme.
3. The default keys (decision 11), once the view actions have been in a release: `prefix+n`,
   `prefix+p` and `prefix+1` to `prefix+9` move from the tab actions to the view actions in
   `defaults.ts`, with the regenerated bindings docs, the guide's tables, the tutorial's lesson 6
   and tmux table, and the `ctrl+b ?` overlay's screenshot. A keymap change, so it goes alone.

Each is complete by itself, so no `vimma.feature.*` flag is needed.
