# Spec: zoom-next-pane

Status: draft · Area: core (`packages/vimma-core/src/panes/panes.ts`, `keys/actions.ts`,
`config/defaults.ts`, `ui/statusbar.ts`), host (`split/PaneView.mts`, `host/pane-ops.mts`,
`host/runners.mts`) · Upstream patches: none · ADR: none

Issue: [#2651](https://github.com/vimma-browser/vimma/issues/2651)

## Summary

A zoomed pane fills the window, and one key moves the zoom on to the next pane of the split
without showing the layout in between. Today every pane focus move ends the zoom, so reading the
panes of a split one after the other at full size takes two keys per pane. The status bar also
says when the pane on screen is a zoomed one.

## Problem

`zoom` (`ctrl+b z`, `ctrl+w o`) gives the focused pane the whole content area. Every way of
reaching another pane then ends the zoom: the focus keys (`ctrl+b h j k l`), `next_pane` and
`previous_pane`, and selecting another pane's tab
([m4-split-panes](m4-split-panes.md), sub-spec 4; [pane-order](pane-order.md), behaviour 16).

- A split holds three documents. To read each at full size the user presses `ctrl+b z`, then for
  every next one a focus key and `ctrl+b z` again, and sees the three-pane layout flash between
  them.
- tmux has the same default, and an answer to it: `select-pane -Z` and `last-pane -Z` keep the
  window zoomed while the active pane changes (below, Research). Vimma has no counterpart.
- While a pane is zoomed the status bar reads `pane 2/3`, the same as unzoomed. Nothing on
  screen says that other panes sit behind the page, because the focus border is not drawn on a
  zoomed pane ([pane-focus-highlight](pane-focus-highlight.md), decision 7).

## Behaviour

"Reading order" is the order the status bar's `pane n/m` counts: left to right, then top to
bottom ([pane-order](pane-order.md)).

1. `zoom_next` on an unzoomed split zooms the focused pane, as `zoom` does.
2. `zoom_next` on a zoomed split moves focus to the next pane in reading order and zooms that
   pane instead. The split stays zoomed throughout: the layout with every pane is not drawn in
   between.
3. `zoom_previous` does the same toward the previous pane in reading order.
4. After the last pane `zoom_next` goes to the first, and `zoom_previous` from the first goes to
   the last (open question 4).
5. A count repeats the move: `2` before the key moves the zoom two panes on. On an unzoomed
   split the count is ignored, and the focused pane zooms.
6. The pane that receives the zoom gets the effects of a pane focus move: its page has keyboard
   focus, its tab is the selected tab, the address bar shows its address, and it becomes the
   most recently used pane.
7. The pane that loses the zoom pauses as every zoomed-away pane does, and the pane that
   receives it resumes. Each keeps its scroll position and its page is not reloaded.
8. `zoom` (`ctrl+b z`, `ctrl+w o`) on a split zoomed this way unzooms, and the focused pane is
   the one that was zoomed last.
9. The focus keys (`ctrl+b h j k l`, `ctrl+w h j k l`), `next_pane`, `previous_pane` and
   selecting another pane's tab end the zoom, as they do today (open questions 1 and 2).
10. With one pane, on a tab outside a split, and while a split is hidden behind a lone tab, both
    actions do nothing, as `zoom` does.
11. While a pane is zoomed the status bar's pane segment ends in `zoomed`: `pane 2/3 zoomed`, or
    `S2 pane 2/3 zoomed` in a workspace with several splits. This holds for a zoom made with
    `zoom` too. Unzoomed, the segment reads as today.
12. A zoom moved this way survives a restart like any zoom: the split comes back zoomed on the
    pane that was zoomed last.
13. `zoom_next` has the default key `ctrl+b shift+z`; `zoom_previous` has none (open question 3).
    Both are bound in `config.toml` under `[keys]`, as every action is:
    `zoom_previous = ["prefix+alt+z"]`.

## Research

Vimma's code, read at `main` when this spec was written:

- **A focus move ends the zoom in core.** `focused()` in
  `packages/vimma-core/src/panes/panes.ts` sets `zoom: null` with the new focus, and `focus()`,
  `focusPane()` and `cyclePane()` all go through it. `toggleZoom()` sets `zoom` to the focused
  pane's id or to `null`. The zoomed pane is therefore always the focused pane.
- **The host draws from the core state.** `layout()` returns one rectangle, the whole area, for
  a zoomed state (`panes.ts`). `planSplit()` in `packages/vimma-core/src/panes/splitplan.ts`
  lists every member's tab but the zoomed pane's as hidden. `PaneView.mts` (`reconcile()`)
  marks those panels `vimma-zoomed-away` (`split/layout.mts`), which hides them with
  `-moz-subtree-hidden-only-visually`, sets `docShellIsActive = true` on the browsers the plan
  shows and `false` on the others. `#keepInactive()` deactivates a zoomed-away pane again when
  Firefox wakes it.
- **What "paused" means.** A zoomed-away pane's docshell is inactive, as a background tab's is:
  the page stops painting, and its frames and scroll position stay
  ([m4-split-panes](m4-split-panes.md), sub-spec 2, and its test
  `zoom_hides_the_other_panes_visually_and_unzoom_restores_them` in
  `tests/browser/browser_vimma_split_contract.ts`). What else Firefox does to an inactive
  docshell (timers, media) was not measured for this spec; the design does not depend on it,
  because a stepped zoom leaves each pane in a state a plain zoom already produces.
- **The status bar has no zoom marker.** `paneText()` in
  `packages/vimma-core/src/ui/statusbar.ts` builds `pane n/m` from the pane's index and the
  count. Its input (`PaneStatus`) carries no zoom field. The control protocol's `state` already
  reports `"zoomed"` for the shown split ([multiple-splits](multiple-splits.md)).
- **The key is free.** `packages/vimma-core/src/config/defaults.ts` binds `prefix+z` to `zoom`
  and nothing to `prefix+shift+z`. `ctrl+shift+z` without the prefix is `devtools_debugger`,
  which a prefix chord does not touch. `next_pane` and `previous_pane` have no default key
  ([pane-order](pane-order.md), behaviour 18).

tmux 3.8, from its manual page (`man tmux`):

- `select-pane [-DdeLlMmRUZ]`: "-Z keeps the window zoomed if it was zoomed". `last-pane -Z`
  and `rotate-window -Z` have the same flag. Without `-Z`, selecting another pane unzooms.
- The default keys are `z` ("Toggle zoom state of the current pane"), `o` ("Select the next
  pane in the current window") and `;` ("Move to the previously active pane"). No default key
  passes `-Z`: a user binds it, for example `bind Z select-pane -Z -t :.+`.
- `window_zoomed_flag` is "1 if window is zoomed", and the status line shows it as a window
  flag: `Z`, "The window's active pane is zoomed".

No Firefox behaviour beyond what m4-split-panes already measured is involved: the change moves
an attribute and a docshell flag that zoom sets today from one panel to another.

## Design

1. **Two new actions, `zoom_next` and `zoom_previous`.** Their ids are `pane.zoom_next` and
   `pane.zoom_previous`, in the pane group of `actions.ts`, described as "Zoom the next pane,
   keeping the zoom" and "Zoom the previous pane, keeping the zoom". The existing focus actions
   keep their behaviour, because users rely on a focus key to leave a zoom and no key they have
   learned changes meaning. Open question 1 weighs this against an option on the existing moves.
2. **One key enters the zoom and steps it.** On an unzoomed split `zoom_next` zooms the focused
   pane rather than the next one, so that a single key serves the whole walk: the first press
   zooms what the user is looking at, each further press shows the next pane. Rejected: zooming
   the next pane on the first press, because the user then never sees the pane they started on
   at full size. Rejected: doing nothing while unzoomed, because it needs `ctrl+b z` first for
   no gain.
3. **Core: `cycleZoom(s, step)` in `panes.ts`.** For `s.zoom === null` it returns
   `toggleZoom(s)`. Otherwise it picks the pane `step` places on in `leaves(s)`, wrapping as
   `cyclePane` does, and returns the state with `focus` and `zoom` set to that pane and the pane
   moved to the front of `mru`. Landing on the zoomed pane returns the input state itself. Focus
   and zoom move in one state change, so that the host never sees an unzoomed state between two
   zoomed ones and the invariant "the zoomed pane is the focused pane" holds.
4. **Host: one reconcile per step.** `PaneView.cycleZoom(step)` sets the new state, and the
   existing `reconcile()` does the rest, because it already derives the hidden panels and the
   active docshells from `zoom`: the new pane's panel loses `vimma-zoomed-away` and its docshell
   becomes active, the old one's gains the attribute and becomes inactive. `pane-ops.mts` adds a
   runner that passes the count as the step and then calls `focusPage`, as `cyclePanes` does. No
   new mechanism pauses or resumes a page, so a stepped zoom cannot leave a pane in a state that
   a plain zoom would not.
5. **Only one pane is ever active.** Stepping activates the pane that receives the zoom and
   deactivates the one that loses it; the other panes stay inactive. Rejected: waking every pane
   during the step so that the next one is already painted, because it costs the CPU and memory
   that pausing saves and a paused pane keeps its frame tree, so it paints at once when woken.
6. **Reading order, wrapping.** The zoom moves in the order of `leaves()`, the order
   `pane n/m` counts, so that the number in the status bar goes up by one with each press.
   Rejected: most-recently-used order, because the order then depends on history the user
   cannot see while zoomed.
7. **The status bar names the zoom.** `PaneStatus` gets `zoomed?: boolean`, the host fills it
   from the shown tree, and `paneText()` appends ` zoomed`. The marker covers every zoom, not
   only a stepped one, because the state is the same and a walk through the panes makes it last
   longer. A word is used since the status bar's other pane states are words (`split 3 hidden`);
   a single letter, as tmux's window flag, was rejected because it has to be learned.
8. **No new config key and no new protocol field.** The actions are bound like any other, and
   `state` already reports `zoomed` and `focus`, so a test or a script can follow the zoom
   without a protocol change.
9. **Tab keys are out of scope.** `ctrl+b n`, `gt`, `alt+1..8` and tab search select a tab, and
   selecting a zoomed-away pane's tab keeps ending the zoom
   ([m4-split-panes](m4-split-panes.md), sub-spec 4), because a tab selection can come from
   Firefox or an extension and has to show the tab it names; whether it should keep a zoom is a
   separate decision.

## Security and privacy

No new surface. The actions change which pane of the user's own split is shown and active. They
read no page content and add no control-protocol command. They are not agent key actions, as
`pane.next` and `pane.previous` are not (`packages/vimma-core/test/agent-keys.test.ts`), because
the layout of the user's window is the user's.

## Tests

Written first and seen to fail.

Vitest, `packages/vimma-core/test/panes.test.ts`:

- `cycleZoom zooms the focused pane of an unzoomed tree` (1, 5).
- `cycleZoom moves focus and zoom to the next pane in reading order` (2), with the pane at the
  front of `mru` (6).
- `cycleZoom with a negative step goes back` (3).
- `cycleZoom wraps past the last and the first pane` (4).
- `cycleZoom by a multiple of the pane count returns the same state` (5).
- `toggleZoom after cycleZoom unzooms with focus on the last zoomed pane` (8).
- `focus, focusPane and cyclePane still end a zoom` (9).
- A property test: after any sequence of `cycleZoom` steps on a zoomed tree, `zoom === focus`
  and `mru[0] === focus`.

Vitest, `packages/vimma-core/test/statusbar.test.ts`:

- `the pane segment ends in zoomed while a pane is zoomed`, with one split and with several
  (11).

Vitest, `actions.test.ts`, `snapshot.test.ts` and the generated docs: the two actions, the
default key and the help overlay's snapshot (13). `agent-keys.test.ts`:
`pane.zoom_next and pane.zoom_previous are actions, and not agent key actions`.

Mochitest, `tests/browser/browser_vimma_pane_zoom_next.ts`, three panes:

- `zoom_next_zooms_then_steps_through_the_panes`: after each `ctrl+b shift+z` exactly one panel
  lacks `vimma-zoomed-away`, it has the whole content area, it is the selected tab and its page
  has focus (1, 2, 4, 6).
- `only_the_zoomed_pane_is_active`: after each step `docShellIsActive` is true for the zoomed
  pane's browser and false for the others, and no step leaves two browsers active (7).
- `a_step_keeps_scroll_and_does_not_reload`: a pane scrolled before the walk has the same
  scroll position and the same inner window after a full round (7).
- `zoom_previous_and_a_count` (3, 5).
- `zoom_unzooms_onto_the_last_zoomed_pane` and `a_focus_key_still_unzooms` (8, 9).
- `one_pane_and_a_hidden_split_do_nothing` (10).
- `the_status_bar_says_zoomed` (11).

e2e, `tests/e2e/scenarios/zoom-next-pane.json`: three fixture pages in a split, `ctrl+b shift+z`
four times with `state` assertions (`zoomed: true`, `focus` moving in reading order and
wrapping), one screenshot of a stepped zoom with the status bar, then a restart that comes back
zoomed on the same pane (12).

## Docs and changelog

- `docs/guide.md`: a row for `ctrl+b shift+z` under the pane keys, the `zoomed` marker in the
  status bar's description, and "Split panes" in "Features at a glance".
- `docs/bindings.md`, `docs/bindings.json`, `docs/config.md` and `defaults.toml` regenerated
  (`npm run gen-docs`), and the `ctrl+b ?` overlay's snapshot.
- Changelog, from the commit subject: "feat(panes): ctrl+b shift+z moves a zoomed pane's zoom to
  the next pane".

## Delivery

One pull request, because the core function, the two actions, the host runner and the status
bar marker are small and are tested together. It is a keymap change, so it lands on its own with
the regenerated bindings docs and a screenshot of the `ctrl+b ?` overlay.

## Open questions

1. **Separate actions, or an option on the existing pane moves?**
   - (a) `zoom_next` and `zoom_previous` as new actions; every existing key behaves as today.
     The feature is visible in the help overlay and bound like any other action. It adds two
     action names.
   - (b) A config key, `[panes] keep_zoom = true`, that makes `next_pane`, `previous_pane` (and
     perhaps the focus keys, question 2) keep a zoom. No new action, but `next_pane` has no
     default key, the feature is invisible until the config is edited, and with the key on a
     user needs `ctrl+b z` to leave a zoom where a focus key used to do it.
   - (c) Both.
   - Recommendation: (a). It changes nothing for current users, and a default key can carry it.
2. **Do `ctrl+b h j k l` keep the zoom?**
   - (a) No: they end the zoom, as today and as tmux's `select-pane -L` does without `-Z`.
   - (b) Yes, always. A zoomed user cannot see which pane lies in which direction, so the move
     is blind, and a direction with no neighbour does nothing without saying why.
   - (c) Only with a config key (`[panes] keep_zoom`, as in question 1 (b)).
   - Recommendation: (a). Directions need the layout on screen; reading order does not.
3. **Which default key?**
   - (a) `ctrl+b shift+z` for `zoom_next`, none for `zoom_previous`. It is free, sits on the
     zoom key, and wrapping reaches every pane with one key.
   - (b) `ctrl+b shift+z` for `zoom_next` and `ctrl+b alt+z` for `zoom_previous`.
   - (c) No default key for either, as `next_pane` and `previous_pane` have none.
   - Recommendation: (a). A second default key for a move that wrapping already covers uses a
     prefix slot for little.
4. **Does the zoom wrap after the last pane?**
   - (a) Wrap: last to first and first to last, as `next_pane` does. One key walks the split
     round and round.
   - (b) Stop at the last pane. The key then does nothing at the end, and going back needs
     `zoom_previous`, which would need a default key.
   - (c) Unzoom after the last pane, so a full round ends on the layout. The key's effect then
     depends on where the walk started.
   - Recommendation: (a).
