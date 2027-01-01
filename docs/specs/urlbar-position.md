# Spec: urlbar-position

Status: draft · Area: `packages/vimma-core/src/config/config.ts`, `config/defaults.ts`;
`src/browser/base/content/vimma/ui/toolbar.mts`, `config/ConfigHost.sys.mts`;
`src/browser/themes/shared/vimma/toolbar.css`, `firefox-toolbar.css`, `notice.css`;
`docs/security/06-chrome-ui-rendering.md` · Upstream patches: none · ADR: none

Issue: [#2843](https://github.com/vimma-browser/vimma/issues/2843)

Builds on the hidden toolbar and its minimal bar of [toolbar-toggle](toolbar-toggle.md), the
status bar of [m2-statusbar-whichkey](m2-statusbar-whichkey.md), the theme tokens of
[m5-core-config-and-theme](m5-core-config-and-theme.md) and the text size of
[ui-font-size](ui-font-size.md). Engine paths are relative to `engine/` and were checked against
Firefox 162.0.2. The design was not prototyped: the Research section says which of its facts were
read from the source and which the first sub-PR has to prove in a build.

## Summary

With Firefox's toolbar hidden, Vimma's default, typing an address shows a minimal bar at the top
of the window. A setting, `[ui] urlbar_position`, moves that bar: `"center"` floats it over the
page as a box in the upper part of the window, with Firefox's suggestions below it, and
`"bottom"` puts it just above the status bar, with the suggestions opening upward. The eyes stay
near the middle of a large window, or near the status bar and the command line, instead of
travelling to the top edge for every address. Permission prompts, passkey prompts and the site's
identity keep their place at the top, because they are the security UI that says which site is
asking.

## Problem

- The minimal bar always opens at the window's top edge ([toolbar-toggle](toolbar-toggle.md),
  behaviour 2), which leaves placement out of scope. On a large or ultrawide monitor that is the
  farthest point from where the user reads, and from the status bar and the command line at the
  bottom, where every other line of Vimma's text input lives.
- Vimma's own overlays (the pickers, the help overlay) open in the middle of the window. The
  address bar is the one keyboard-opened overlay that does not.
- No setting moves it. `[ui] toolbar` only chooses between the whole toolbar and the hidden one.

## Behaviour

1. `[ui] urlbar_position` in `config.toml` takes `"top"` (the default), `"center"` or `"bottom"`.
   Any other value is a config error that names the closest value, and the last good config
   stays. A change to the line applies to every open window when the file is reloaded, without a
   restart.
2. The setting places the minimal bar only: the URL field alone, shown while the address bar has
   focus and the toolbar is hidden. With `"top"`, or with no line, nothing differs from today.
3. With `"center"`, every way to the address bar (`I`, `ctrl+l`, `alt+d`, `F6`, `t`, `ctrl+t`,
   `ctrl+b c`, a new pane) shows the field as a box centred horizontally in the window, with its
   top edge one fifth of the window's height below the window's top. The box is as wide as a
   picker: 48 rem scaled by the UI font size, and never wider than the window less 4 rem.
   Firefox's suggestions open directly below the field, as wide as the field. The page behind
   does not move, resize or dim.
4. With `"bottom"`, the field is the same box, centred horizontally, with its bottom edge on the
   status bar's top edge. The suggestions open above the field, in Firefox's order: the first
   suggestion is the top row, and `Down`, `Up` and `Tab` move through them as they do today.
5. The status bar must stay fully visible in every position: neither the field nor the
   suggestions may cover any part of it, because it names the page's site while the field is open
   ([06-chrome-ui-rendering](../security/06-chrome-ui-rendering.md), C3). The suggestions list is
   cut to the room between the field and the window's edge or the status bar, as Firefox cuts it
   at the window's bottom today.
6. `Enter`, `Esc`, search mode, the one-off search keys and every other key in the field behave as
   in the top position. Focus enters and leaves the field in the same ways, and the bar hides when
   focus leaves it.
7. A permission prompt, a passkey or security key prompt, the site's identity panel, an add-on's
   popup and every other panel that hangs from the toolbar show the prompt bar or the full toolbar
   at the top of the window, in every position. When one of them opens while the field is focused
   in the centre or at the bottom, the address bar moves to the top with the field still focused,
   and returns to the chosen position when the panel closes and the field still has focus.
8. The setting has no effect where Firefox owns the toolbar: with the toolbar shown (`ctrl+b u` or
   `[ui] toolbar = "shown"`), in F11 fullscreen, in DOM fullscreen, in customize mode, in pop-up
   windows, taskbar tabs and mini windows. The address bar is where Firefox puts it there.
9. A private window places the bar as a normal window does, and its status bar still says
   `private`.
10. With a split, the box is centred in the window, not in the focused pane, and with the side
    panel open it is centred in the window and drawn over the panel where they overlap.
11. A notice that shows while the bottom bar is open sits above the bar, as it sits above the
    command line, so neither hides the other.
12. The box follows Vimma's theme in every position, from the built-in palette or an Omarchy
    theme, dark or light, including a theme that gives only its base colours: the field and the
    suggestions keep the colours they have at the top, and the floating box has a one-pixel border
    in the muted colour and the theme's corner radius, as a picker has.
13. A screen reader hears the field and its suggestions as it does at the top, because the
    elements, their roles and their order in the document do not change.

Out of scope: moving permission prompts, passkey prompts, tab dialogs (the passkey PIN entry among
them) or any other Firefox panel (decision 6); moving the whole toolbar or the address bar of a
shown toolbar; a position per window, workspace or site; a key or command that switches the
position at run time; reversing the suggestions' order (open question 3); animating the bar.

## Research

### Vimma today

- **The minimal bar** (`src/browser/base/content/vimma/ui/toolbar.mts`,
  `src/browser/themes/shared/vimma/toolbar.css`). While `vimma.ui.toolbar.hidden` is on,
  `#nav-bar` is absolutely positioned inside `#navigator-toolbox`, which is `position: relative`
  with `z-index: var(--browser-area-z-index-toolbox-while-animating)` and `overflow: visible`.
  Each window keeps a set of reasons to reveal the bar, each asking for a size: minimal, prompt or
  full; the largest wins. The root attributes `vimma-toolbar-revealed`, `vimma-toolbar-minimal`
  and `vimma-toolbar-prompt` say which size shows. In the minimal size every child of the bar but
  `#urlbar-container` is `visibility: hidden` and keeps its box, the bar's own row is not painted
  and lets the pointer through, and the field sits where, and as wide as, it sits in the whole
  toolbar.
- **Why the bar keeps its layout.** Firefox's `OverflowableToolbar` measures the bar's children on
  a window resize; the bar keeps its full width and its children their boxes so that the
  measurement is the same hidden or shown (toolbar-toggle, decision 6 and its Research).
- **Where Firefox owns the toolbar.** `toolbar.mts` (`FIREFOX_OWNS`) and `toolbar.css` leave
  `[customizing]`, `[popup-window]`, `[taskbartab]`, `[mini-window]`, `[inFullscreen]` and
  `[inDOMFullscreen]` alone.
- **The setting's neighbours.** `[ui] toolbar` is validated in
  `packages/vimma-core/src/config/config.ts`, and `config/ConfigHost.sys.mts` writes the pref
  from it at startup and when the line changes.
- **Stacking.** The status bar has `z-index: 5` (`statusbar.css`), the command line's panel
  `z-index: 10` and a place at the bottom of the content, above the status bar (`cmdline.css`).
  The notice is `position: fixed` above the status bar, and moves above the command line while
  one is open (`cmdline.css`, `--vimma-notice-over-cmdline`). `--vimma-statusbar-height` on the
  root gives the status bar's height.
- **Overlays.** A picker is `min(48rem × the font scale, 100vw − 4rem)` wide, bordered in
  `--vimma-muted` with `--vimma-radius` corners (`picker.css`). The command line's completions
  open above its line with the first completion at the top (`cmdline.css`).
- **Colours.** `firefox-toolbar.css` sets Firefox's `--urlbar-*` and `--urlbarview-*` tokens from
  Vimma's theme tokens for the field and the suggestions, toolbar shown or hidden.
- **The origin indicator.** The minimal bar shows no site identity; the status bar is the origin
  indicator while it is open, and a permission prompt must hang from its icon in the address bar
  at the top ([06-chrome-ui-rendering](../security/06-chrome-ui-rendering.md), C3).

### Firefox (engine/, Firefox 162.0.2)

- **The suggestions are a popover anchored to the field.** The results view (`.urlbarView`) is a
  top-layer popover shown with `showPopover()`
  (`browser/components/urlbar/content/UrlbarInputBase.mjs:3207–3213`). It is placed with CSS
  anchor positioning against the field's input container: `anchor-name: --urlbar-anchor` on
  `.urlbar-input-container` (`browser/themes/shared/urlbar.css:379`), and on the open view
  `position: fixed; position-anchor: --urlbar-anchor; position-area: block-end center`
  (`urlbar.css:605–612`). There is no fallback position, so the view always opens below the field
  and never flips. Its `max-height` is the room left in that area (`urlbar.css:620`).
- **The popover needs the field inside a toolbar.** `#popoverAllowed` is
  `!!this.closest("toolbar")` in a chrome window (`UrlbarInputBase.mjs:641–648`). A field moved
  out of `#nav-bar` in the document gets no suggestions.
- **The field and the view paint one surface in two halves.** `.urlbar-background` grows past the
  field and drops its lower corners while the view is open (`urlbar.css:330–350`), and
  `.urlbarView-background` paints the rest, each half clipped at the seam so that their shadows
  meet (`urlbar.css:339–350`, `633–652`). Both halves assume the view is below the field.
- **Two view style sheets.** `browser/themes/shared/urlbar/view.css:5–7` imports `view-nova.css`
  or `view-proton.css` by the pref `browser.nova.enabled`, which this engine locks on
  (`browser/app/profile/firefox.js:2304`). `urlbar.css` itself branches on the same pref in five
  places.
- **Maximum rows.** `browser.urlbar.maxRichResults` is 10 (`browser/app/profile/firefox.js:498`).
- **Doorhangers wait while an address is being edited.** `shouldSuppress`
  (`browser/base/content/browser.js:461–476`) holds every doorhanger back while the field is
  focused and its text is edited, and shows it once that ends. A focused field whose text is
  still the page's address does not hold them back.
- **The passkey PIN entry is a tab dialog**, not a doorhanger: `Services.prompt.promptPasswordBC`
  ([webauthn-prompts](webauthn-prompts.md), Research). Firefox centres a tab dialog in the page's
  own area (`browser/themes/shared/tabbrowser/content-area.css:1264–1280`). The other passkey
  prompts are doorhangers anchored in the address bar.
- **Stacking levels.** `browser/themes/shared/browser-shared.css:113–120`: the toolbox 0, the
  sidebar 1, the tabbox 2, and 4 for a toolbox floating over the content, the level Vimma's hidden
  toolbar already uses.
- **How much this area moves.** Between Firefox 158.0, which toolbar-toggle was checked against,
  and 162.0.2, `urlbar.css` moved from `browser/themes/shared/urlbar/` to
  `browser/themes/shared/`, the Nova view sheet appeared next to the Proton one, and mini windows
  gained a toolbar of their own. The popover and its anchor were already there in 158.0.

### Zen

Read from `zen-browser/desktop` at commit `b1a73e65` (31 Dec 2026), which builds on Firefox
162.0.2 (`surfer.json`). Prior art only: nothing in the design uses Zen's code.

- Zen's floating address bar (`zen.urlbar.behavior` `float` or `floating-on-type`) styles
  `#urlbar[open][zen-floating-urlbar="true"]` in place: `left: 50%`, `translate: -50% 0`,
  `top: var(--zen-urlbar-top)`, a fixed width, `z-index: 1000`
  (`src/zen/common/styles/zen-omnibox.css:468–483`). The field is never moved in the document.
- To do that Zen replaces Firefox's popover handling: a 676-line patch to `UrlbarInputBase.mjs`
  (`src/browser/components/urlbar/content/UrlbarInputBase-mjs.patch`) removes `popover` from the
  view, makes the whole `#urlbar` the popover and restores the `breakout-extend` attribute that
  Firefox dropped. The field and its results are then one top-layer element that CSS can put
  anywhere.
- Zen has no bottom position for the address bar in these files.

### Not checked in a build

- That `position: fixed` on `#urlbar` inside `#nav-bar` resolves against the window (no ancestor
  with a transform, filter or containment makes a containing block for it) and keeps the field
  focusable and hit-testable there.
- That the anchored view follows a fixed-position anchor outside its toolbar's box, and that
  `position-area: block-start center` opens it upward with the `max-height` Firefox computes.
- That the field at the toolbox's level (4) draws over Vimma's side panel and both panes of a
  split.

Sub-PR 1 starts with a mochitest that measures these, before any other code (Delivery).

## Design

1. **The setting is `[ui] urlbar_position`, a string.** It sits in `[ui]` next to `toolbar`,
   because it places a part of the same chrome and a reader of `config.toml` finds the two
   together. Rejected: a `[toolbar]` table, because `[ui] toolbar` is already a key, and a table
   and a key of the same name in two places read as one setting; a `[urlbar]` table, because one
   key does not earn a top-level table, and Firefox's address bar settings stay in `[firefox]`.
2. **The default is `"top"`.** Nothing changes for a profile without the line, because the place
   of the address bar is what a new user expects from a browser and a changed default needs its
   own decision (open question 2).
3. **One state for every window, in a pref.** `vimma.ui.urlbar.position` (string, default
   `"top"`) is observed live in every window, and `ConfigHost` writes it from the config at
   startup and when the line changes, as it writes `vimma.ui.toolbar.hidden`, so that the two
   settings of one bar apply in the same way. `toolbar.mts` mirrors it into the root attribute
   `vimma-urlbar-position`, set only for `"center"` and `"bottom"`. There is no toggle, so the
   pref never differs from the config.
4. **Only the minimal size moves.** The CSS is keyed on the minimal size alone
   (`[vimma-toolbar-minimal]:not([vimma-toolbar-prompt])`) together with the position attribute,
   so that the prompt bar and the full toolbar are untouched by construction. Reason: those sizes
   exist to give a panel its anchor beside the site's identity (decision 6).
5. **The field is restyled where it lives; it is not moved in the document and Firefox's code is
   not patched.** In the minimal size `#urlbar` gets `position: fixed`, the picker's width and
   `inset-inline` that centre it, with `top: 20vh` for `"center"` and
   `bottom: var(--vimma-statusbar-height)` for `"bottom"`. `#nav-bar` and `#urlbar-container`
   keep their boxes, so the overflow measurement is unchanged; the field stays inside a
   `toolbar`, so Firefox still allows the suggestions popover; and the popover's anchor is inside
   `#urlbar`, so the suggestions follow the field with no code of Vimma's. Rejected: moving
   `#nav-bar`, because its hidden children would have to be re-laid out to centre the field and
   the prompt bar would inherit the change; moving the field in the document, because it loses
   the popover; Zen's approach of making `#urlbar` the popover, because it needs a large patch to
   a file Firefox changes often, against the rule that upstream files are touched only to inject
   Vimma's.
6. **Prompts and panels stay at the top.** A permission prompt, a passkey or security key prompt
   and the site's identity panel hang from their icons in the address bar at the top, next to the
   site's identity, because that is the one place where Firefox's security UI says which site is
   asking, and C3 requires it. A prompt that followed the field to the middle of the page would
   sit among page content, where a page can draw a convincing copy. The passkey PIN entry and the
   other tab dialogs are placed by Firefox over the page that asked, already centred in it, and
   stay Firefox's, because their place ties them to their tab. Add-on popups and toolbar panels
   need their buttons, which only the full toolbar has.
7. **A larger size wins over the position, with focus kept.** When a prompt asks for the prompt
   bar while the field is focused in the centre or at the bottom, the size becomes prompt and the
   position rules stop matching, so the whole address bar shows at the top with the field still
   focused; when the prompt closes, the minimal size and the chosen position return. Reason: the
   prompt's anchor outranks the field's place, and Firefox already holds prompts back while an
   address is being edited, so the move happens only when nothing has been typed.
8. **The vertical place in the centre is fixed: the field's top edge at one fifth of the window's
   height.** The suggestions grow and shrink with every key, so a box centred as a whole would
   move the field while the user types into it. One fifth leaves room for ten rows below the
   field in a window 800 px tall or more; in a shorter window the list is cut by Firefox's own
   `max-height`. Rejected: the exact middle, because half the window is too little room for the
   list on a laptop screen.
9. **At the bottom the suggestions open upward in Firefox's order.** Vimma sets
   `position-area: block-start center` on the open view and mirrors the two halves of the joint
   background (the corner radii, the overhang and the clip at the seam), so that the view sits on
   top of the field as one surface. The rows keep their order, because the keys that move through
   them then need no change, and Vimma's command line already lists its completions above its
   line with the first at the top. Rejected: reversing the rows so that the best match is next to
   the field, because `Up` and `Down` would have to be swapped inside Firefox's controller, and a
   screen reader would read an order the screen does not show (open question 3).
10. **The status bar is never covered.** The bottom field rests on the status bar's top edge, and
    in every moved position the view's `max-height` and inset leave the status bar's height free,
    because the status bar is the origin indicator while the field is open. The notice moves above
    the bottom bar through the mechanism the command line uses, a custom property that `notice.css`
    adds to its `bottom`, so that an error is not hidden behind the field.
11. **The box is centred in the window.** `#nav-bar` spans the window, and the pickers and the
    help overlay centre on the window too, so every keyboard-opened overlay lands in the same
    place whatever the split or the side panel looks like. Rejected: centring in the focused pane,
    because the address bar belongs to the window and a field that changes place with the focused
    pane has to be found again at each use (open question 4).
12. **The page is not dimmed.** The field opens on every new tab and every `I`, so a backdrop
    would flash over the page far more often than a picker's does, and the top position has none.
    The box has an opaque background, a border and the theme's radius, which keep it readable over
    any page.
13. **Firefox's places are left alone.** The rules sit inside the same selector that excludes
    customize mode, pop-up windows, taskbar tabs, mini windows and both fullscreens, and apply
    only while the toolbar is hidden, because Firefox's own toolbox handling owns those cases
    (toolbar-toggle, decision 5) and a pop-up window's read-only address bar is anti-spoofing UI.
14. **No feature flag.** Each sub-PR is complete by itself: until sub-PR 2 merges, `"bottom"` is
    refused as an unknown value, so `main` never holds a half-built position.
15. **Firefox updates are guarded by tests that measure.** The design depends on four upstream
    facts: the anchor name on the input container, the view's `position-area`, the rule that the field is inside a `toolbar` and the two-half background. The mochitests assert rectangles (the field's
    place, the view's edges against the field and the status bar) instead of CSS text, so that a
    Firefox bump that changes any of them fails the required check at once, and
    [rebase.md](../rebase.md) gains a line naming these selectors. Should Firefox drop the
    anchor-positioned popover, the moved positions fall back to `"top"` until they are rebuilt,
    because a bar that opens at the top still works and one that opens detached from its
    suggestions does not.

## Security and privacy

The change moves chrome UI that a page can imitate, so it is covered by
[06-chrome-ui-rendering](../security/06-chrome-ui-rendering.md), and each implementing pull
request gets the separate review that `docs/security/` changes need.

- **No new origin indicator and none removed.** The minimal bar shows no site identity in any
  position. The status bar stays the origin indicator and must stay uncovered (behaviour 5).
- **No prompt moves.** Every doorhanger keeps its anchor beside the site's identity at the top
  (decision 6). C3's rule that a prompt never opens unanchored is unchanged, and gains a test
  with each moved position.
- **Imitation.** With the toolbar hidden there is no strip of the window a page cannot draw on,
  so a page can already draw a fake address field at the top. A field in the middle is no easier
  to fake than one at the top, and what the user types into a fake field goes to the page in
  both cases. The real field opens only on the user's own key or command.
- **Pop-up windows** keep their read-only address bar at the top (decision 13).
- **Privacy.** The setting is one string in `config.toml` and one pref. Nothing is stored or sent.

## Tests

Written first and seen to fail.

- **vitest** (`packages/vimma-core/test/config-v2.test.ts`, `config-reference.test.ts`):
  - `urlbar_position takes top, center and bottom` (behaviour 1);
  - `an unknown urlbar_position names the closest value` (behaviour 1);
  - `urlbar_position defaults to top` (behaviours 1 and 2).
- **mochitest** (`tests/browser/browser_vimma_urlbar_position.ts`, new; rectangles measured with
  `getBoundingClientRect`):
  - `a_fixed_field_keeps_its_suggestions`: the feasibility check of Research, first in sub-PR 1;
  - `top_is_unchanged` (behaviour 2);
  - `center_places_the_field_and_the_suggestions_below_it` (behaviour 3);
  - `bottom_rests_on_the_status_bar_and_opens_upward` (behaviour 4);
  - `the_status_bar_is_never_covered`, with ten suggestions in a short window, for each position
    (behaviour 5);
  - `enter_and_esc_leave_the_moved_bar` (behaviour 6);
  - `a_prompt_moves_the_bar_to_the_top_and_back` and
    `a_permission_prompt_hangs_from_its_icon_in_every_position` (behaviour 7);
  - `a_shown_toolbar_ignores_the_position` and `firefox_owned_windows_ignore_the_position`
    (F11 fullscreen, a pop-up window, customize mode; behaviour 8);
  - `a_private_window_places_the_bar_the_same` (behaviour 9);
  - `the_box_is_centred_in_the_window_with_a_split_and_the_side_panel` (behaviour 10);
  - `a_notice_sits_above_the_bottom_bar` (behaviour 11);
  - `the_box_takes_the_theme`, computed colours, border and radius (behaviour 12);
  - `the_field_and_results_keep_their_roles_and_order` (behaviour 13);
  - `a_reload_moves_the_bar_in_open_windows` (behaviour 1).
- **e2e** (`tests/e2e`): one scenario per moved position with a screenshot baseline of the open
  bar with suggestions, in the built-in theme (behaviours 3, 4 and 12).
- **Screenshots looked at for each sub-PR**: the open bar with suggestions in an Omarchy theme and
  in a stock theme, dark and light, with a split and with the side panel open.

## Docs and changelog

- `docs/guide.md`, "Hiding the toolbar": the "Typing an address" item says where the bar can be
  and names the setting; the `config.toml` section gains the line.
- `docs/config.md` and `defaults.toml`, regenerated by `npm run gen-docs`.
- `docs/security/06-chrome-ui-rendering.md`, C3: the minimal bar's position, the status bar kept
  uncovered, and the prompt bar staying at the top, with links to the tests.
- `docs/rebase.md`: the upstream selectors the feature depends on (decision 15).
- [toolbar-toggle](toolbar-toggle.md): a `(Since changed: …)` note at behaviour 2 and at its "Out
  of scope" line.
- Changelog, from the commit subjects: `feat(ui): the address bar can open in the centre of the window` and `feat(ui): the address bar can open at the bottom`.

## Delivery

Each sub-PR is security-sensitive (chrome UI rendering), so each gets the separate review.

1. **`"center"`.** The setting with `"top"` and `"center"`, the pref, the root attribute, the
   centred box and its theme rules, behaviours 1 to 3 and 5 to 13 for the centre, the docs and
   the C3 text. It starts with the feasibility mochitest; if a fixed field loses its suggestions
   or its focus, the sub-PR stops and the spec's decision 5 is revised before more is built.
2. **`"bottom"`.** The value `"bottom"`, the upward view with its mirrored background, the notice
   above the bar, behaviours 4, 5 and 11 for the bottom, the docs, and the status change to
   `implemented`.

## Open questions

1. **The setting's name and table.** Options: (a) `[ui] urlbar_position`; (b)
   `[toolbar] urlbar_position`, a new table; (c) `[urlbar] position`, a new table. (a) keeps it
   beside `[ui] toolbar` and adds no table; (b) and (c) read well alone but put a `toolbar` key
   and a second table for the same bar in two places. Recommendation: (a), as decision 1 says.
2. **The default.** Options: (a) `"top"` stays the default; (b) `"center"` becomes the default
   once sub-PR 1 has been in a release. (a) changes nothing for anyone; (b) gives every user the
   floating bar, at the cost of moving the address bar away from where a browser user looks for
   it. Recommendation: (a) now, and revisit (b) after a release of use.
3. **The order of the suggestions at the bottom.** Options: (a) Firefox's order, the first
   suggestion at the top of the list, farthest from the field; (b) reversed, the first suggestion
   next to the field, with `Up` and `Down` swapped. (a) needs CSS only and matches the command
   line's completions; (b) puts the best match where the eyes are, but needs Vimma's key handling
   inside Firefox's results, which breaks more easily on a Firefox update, and a reading order
   for screen readers that differs from the screen. Recommendation: (a), and (b) as a later issue
   if the bottom position is used and the order is missed.
4. **What "centre" is centred in.** Options: (a) the window; (b) the focused pane of a split, or
   the page area beside the side panel. (a) is one fixed place, shared with the pickers; (b)
   keeps the field over the page the address is for, but moves it with the focused pane and
   needs the pane's rectangle at every open. Recommendation: (a), as decision 11 says.
5. **The centre's vertical place.** Options: (a) the field's top edge at one fifth of the
   window's height; (b) the exact middle; (c) a second setting for the offset. (a) leaves room
   for the full list and keeps the field still; (b) cuts the list on small screens; (c) is a
   setting few would touch. Recommendation: (a), as decision 8 says.
6. **F11 fullscreen.** Options: (a) Firefox's own sliding toolbox, at the top, as today; (b) the
   chosen position also in F11 fullscreen. (a) adds nothing to maintain; (b) is consistent for a
   user who lives in fullscreen, but means taking over Firefox's fullscreen toolbox handling,
   which toolbar-toggle left to Firefox. Recommendation: (a) in this spec, and (b) as its own
   issue if asked for.
