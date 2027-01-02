# Spec: ui-font-size

Status: implemented · Area: core (`packages/vimma-core/src/config/config.mjs`,
`packages/vimma-core/src/config/defaults.mjs`, `packages/vimma-core/src/config/theme.mjs`), chrome
(`ui/theme-host.mjs`, `ui/request-view.mjs`), the stylesheets in
`src/browser/themes/shared/vimma/`, `docs/guide.md` · Upstream patches: none · ADR: none

Issue: [#1792](https://github.com/vimma-browser/vimma/issues/1792)

Builds on [m5-core-config-and-theme](m5-core-config-and-theme.md) and
[m5-config-load](m5-config-load.md), which are implemented and unchanged by this spec except where
it says so.

## Summary

A new key in `config.toml`, `[theme] font_size`, sets the size of the text in Vimma's own
interface: the status bar, the tab line, the command line, the pickers, the help overlay, the
side panel, notices, link-hint labels and Vimma's own pages. Today only the font family can be
set, and the one way to enlarge the interface is a Firefox pref that enlarges every web page with
it. With the key left out, nothing changes by a pixel.

## Problem

`[theme] font` sets the font family of Vimma's interface
(`packages/vimma-core/src/config/config.mjs`, `THEME_KEYS`); nothing sets its size. The sizes are
literals in the stylesheets: 12 px in the status bar, 13 px in the pickers and the command line,
11 px on a hint label.

- On a high-resolution laptop screen the status bar's 12 px text is small, and a reader who wants
  it at 15 px has no setting for it.
- The workaround is `layout.css.devPixelsPerPx` in `about:config`. It enlarges Vimma's text, and
  with it Firefox's toolbar, every menu and every web page, so page zoom then has to be turned
  down on each site to get the pages back.
- A reader who wants a denser interface, with smaller text than the default, has no setting
  either.

## Behaviour

1. `[theme] font_size = N`, an integer from 9 to 32, is the size in CSS pixels of the text of the
   command line, the pickers, the help overlay (`ctrl+b ?`), live grep and the side panel. The
   default is 13, today's size.
2. Every other text of Vimma's own keeps today's proportion to that size: the status bar, the tab
   line and notices are 12/13 of it, link-hint labels 11/13, `about:vimma` 14/13, the setup page
   15/13, and the start page its present size times N/13. Headings and secondary text inside
   each surface keep their own proportions (`1.15em`, `0.85em`). (Since changed:
   `[theme] hint_font_size`, an integer from 9 to 32, sets the link-hint labels' size on its own,
   through the token `--vimma-hint-font-scale`, that size over 11; left out, the token is the font factor
   and the labels keep 11/13 of `font_size`. Issue
   [#2846](https://github.com/vimma-browser/vimma/issues/2846).)
3. With the key left out, or `font_size = 13`, every surface **must** be pixel for pixel what it
   is without this change: no screenshot baseline in `tests/e2e/baselines/` changes.
4. The status bar and the tab line grow and shrink with their text: their height is today's 20 px
   times N/13, rounded up to a whole pixel. The notice and the command line stay directly above
   the status bar at every size. Both bars fit their content to the new column width, as they do
   after a window resize.
5. A change to the key applies without a restart, in every window and on open start pages, when
   `config.toml` is next read: at the poll (within 2 s) or on `:source`.
6. A value that is not an integer, or is below 9 or above 32, is a config error. The status bar
   shows the file, the line and the message
   `theme.font_size: must be an integer between 9 and 32 (CSS pixels)`, and the config in force
   stays, as for any other bad line.
7. The size is the same on every theme: the built-in palette dark and light, an Omarchy theme, and
   with `[theme.colors]` overrides. `:theme` does not change it.
8. Web pages are not affected: their text, their `rem` and what they can measure stay as they
   are. Firefox's own surfaces (the toolbar, menus, dialogs, the sidebar, Settings and the other
   in-content pages) keep Firefox's sizes (decision 18).
9. The size is in CSS pixels, so it multiplies with whatever sets the size of a CSS pixel: the
   screen's scale, the desktop's text scaling and `layout.css.devPixelsPerPx`. On Vimma's own
   pages (the start page, `about:vimma`, the setup page) it multiplies with page zoom too.
10. The widths that bound text grow and shrink with it, each capped by the window: the pickers,
    the help overlay and its columns, the notice, the find prompt, the side panel and the agent
    chat. At the default they are today's widths. Padding and gaps keep their sizes.
11. No command or key changes the size at run time; it is set only in `config.toml`.

## Research

Vimma's code is `main` at the time of writing; Firefox is the 161.0 source in `engine/`
(`surfer.json`). The Firefox facts were read from the source and not run.

- **The config key.** `[theme]` accepts `source`, `name`, `appearance`, `font` and `colors`
  (`config.mjs`, `THEME_KEYS`). `font` is a string of 1 to 200 characters without quotes, `;`,
  braces, backslashes, angle brackets or control characters (`MAX_FONT`, `FONT_FORBIDDEN`). Every
  numeric key in the file is an integer (`typeError(path, v, "an integer")`, for example
  `[panes] main_size`, an integer percent from 20 to 80); the parser returns integers as
  `BigInt` so that a float can be told apart (`toml.mjs`, `integersAsBigInt`), and TOML floats
  include `inf` and `nan`. Keys are written in snake case (`main_size`, `notice_ms`).
- **The tokens.** `resolveTheme` turns the config and the palette into `--vimma-*` tokens, among
  them `--vimma-font` (`theme.mjs`, `THEME_TOKENS`, `cssFontFamily`). `tokensToCss` writes the
  sheet and throws on any value `resolveTheme` could not have produced: a token is `#rrggbb`,
  `dark` or `light`, or a list of quoted strings and generic family names (`safeToken`,
  `FONT_LIST`). In `paletteToTokens`, a token that names no palette key takes the font list, so a
  token of another kind needs a branch of its own.
- **Reaching the windows.** `ui/theme-host.mjs` injects the token sheet into every browser window
  as an author sheet, into Firefox's themed pages and sidebar documents, and as a `<style>` into
  the start page, `about:vimma` and the setup page (`init`, `attachPage`, `attachDocument`).
  `ConfigHost` hands it `[theme]` on every config load (`config/ConfigHost.sys.mjs`,
  `ThemeHost.setConfig`); `setConfig` copies the fields by name and, when they differ, resolves
  the theme again and swaps the sheet in place in every window and page (`recheck`, `apply`). A
  new token therefore reloads live with no host code beyond passing the field on.
- **The sizes today.** `git grep 'font-size:'` over `src/browser/themes/shared/vimma/` finds 45
  declarations in 13 files. Twelve are absolute: 13 px (`cmdline.css`, `grep.css`,
  `help-overlay.css`, `picker.css`, `side-panel.css`, and the find prompt in
  `firefox-chrome.css`), 12 px (`statusbar.css`, `notice.css`, twice in `tabline.css`), 14 px
  (the root of `about.css`) and 15 px (the root of `setup.css`). Two more are in a `font`
  shorthand, `bold 11px/1.4 monospace`: the hint label (`hints.css`) and the agent chat's link
  label (`side-panel.css`). The other 33 are relative: `em` inside one of those surfaces, or
  `rem` on Vimma's own pages, where the root is the page's own. So 14 declarations carry every
  size, and the relative ones follow them. Two relative sizes sit inside Firefox's surfaces and
  follow Firefox's text: the keys line Vimma adds to a permission prompt (`0.9em`,
  `firefox-toolbar.css`) and the key labels it adds to Firefox's dialogs (`0.9em`, set from
  script in `host/dialog-keys.mjs`).
- **No common base.** The surfaces in a browser window are separate subtrees of
  `browser.xhtml`, whose root takes the system's font (`font: message-box`,
  `toolkit/themes/shared/global-shared.css:57`); each sets its own size on its own element, and
  the three pages are documents of their own. No element exists where one size could be set for
  all of them to inherit.
- **The start page has no size.** `start.css` sets a font family on the root and no size, so the
  root has the keyword `medium`, which Firefox resolves from the family: a list that is one
  generic family takes that generic's default size, anything else the proportional one
  (`servo/components/style/values/specified/font.rs:796-811`, `single_generic` in
  `values/computed/font.rs:870`). With the default `font = "monospace"` that is
  `font.size.monospace.x-western`, 12 in Firefox's defaults for Linux and 13 elsewhere
  (`modules/libpref/init/all.js:2807` in the block of lines 2652 to 2833, and `:2021`); with a
  named font it is `font.size.variable.x-western`, 16 (`all.js:2020`). A `font-size` in `em` or
  percent on the root keeps the keyword, with its factor, and is resolved again when the family
  changes; one in `calc()` drops it (`font.rs:919-942`, `properties/cascade.rs:1418`). The page's
  small-pane rules are media queries in `rem`, which is 16 px there whatever the page's font
  ([start-page](start-page.md), "Small panes").
- **Sizes are quantised.** A computed font size under 1024 px is snapped to 1/60 px
  (`font.rs:1002-1006`), so `calc(12px * 1)` is exactly `12px`.
- **Fixed boxes around text.** One: `--vimma-statusbar-height: 20px` (`statusbar.css`), which is
  the height and line height of the status bar and of the tab line (`tabline.css`) and places the
  notice and the command line above the bar (`notice.css`, `cmdline.css`). A font's glyphs are
  typically about 1.2 times its size high, so the 20 px box, with `overflow: clip` on its
  content, starts to cut the bars' text when that passes about 16 px, a third above today's 12 px
  (an estimate, not measured). Everything else sizes itself to its text: the pickers, the help
  overlay and the side panel scroll, the command line's height is measured (`ui/cmdline.mjs`,
  `--vimma-cmdline-height`), and a hint label is placed by its top left corner
  (`ui/hint-overlay.mjs`). One script assumes a size: `ui/request-view.mjs` scrolls by
  `LINE_PX = 20`, "about a line of the panel's 13px monospace text".
- **Columns are measured.** The status bar and the tab line count their width in columns of
  their font, measured from a hidden probe that a `ResizeObserver` watches, so a change of font
  size re-fits their content without new code (`ui/statusbar.mjs`, `ui/tabline.mjs`).
- **Widths in `rem`.** The pickers, the help overlay, the notice, the find prompt and the side
  panel are sized in `rem` (`width: min(48rem, calc(100vw - 4rem))` in `picker.css`,
  `--vimma-panel-width, 18rem` in `side-panel.css`), and the agent chat in pixels
  (`min(420px, 45vw)`). In a browser window `rem` is the system font's size, so these widths do
  not follow Vimma's text.
- **Hint labels are chrome.** The labels are elements of the browser window over the page's
  `<browser>` (`ui/hint-overlay.mjs`, `hints.css`); no actor draws text inside a web page.
- **Omarchy carries no size.** An Omarchy theme's `colors.toml` holds colours and a mode
  (`theme.mjs`, `PALETTE_KEYS`, `parseOmarchyColors`), and `omarchy-font-set` rewrites font
  families and keeps each program's size (Omarchy 4.5.0, read from
  `/usr/share/omarchy/bin/omarchy-font-set` and a theme directory).
- **What scales a CSS pixel.** `layout.css.devPixelsPerPx` sets the device pixels per CSS pixel,
  for chrome and pages alike (`modules/libpref/init/StaticPrefList.yaml:11258-11269`). The
  desktop's text scaling is applied as full zoom by default (`browser.display.os-zoom-behavior`
  is 1, `StaticPrefList.yaml:1634-1645`; `widget/nsXPLookAndFeel.cpp:317-331`; on GTK the factor
  is the screen's resolution over 96, `widget/gtk/nsLookAndFeel.cpp:109-120`).
- **Firefox's own sizes.** The browser window, its menus and its dialogs take the system's fonts
  with their sizes (`font: message-box`, `font: menu`: `global-shared.css:57-61`,
  `toolkit/themes/shared/menu.css:63-64`). In-content pages such as Settings set a root size of
  15 px from a design token (`toolkit/themes/shared/in-content/common-shared.css:45-47`,
  `--font-size-root` in `toolkit/themes/shared/design-system/dist/tokens-brand.css:31`). Vimma
  gives Settings and the dialogs its font family only
  ([firefox-surfaces-trim](firefox-surfaces-trim.md), decision 8).
- **CSS that could do it.** `round()` with a rounding strategy is parsed in `calc()`
  (`servo/components/style/values/specified/calc.rs:1084-1096`). The `zoom` property is enabled
  (`layout.css.zoom.enabled`, `StaticPrefList.yaml:11804`).
- **Firefox's own range.** Settings → Fonts offers sizes from 9 to 72
  (`browser/components/preferences/dialogs/fonts.xhtml:114-138`).

## Design

Core turns the key into one new token, `--vimma-font-scale`, a plain number: the configured size
over 13. The token sheet carries it to every window and page as it carries the colours. Each
stylesheet multiplies its absolute sizes by it:

```css
#vimma-statusbar {
  font-size: calc(12px * var(--vimma-font-scale, 1));
}
```

Decisions:

1. **One unitless factor, not a size in pixels.** The token is a number that multiplies, because
   the absolute sizes are six different values (11, 12, 13, 14 and 15 px, and the start page's
   default) on elements with no common ancestor to inherit from (Research), so a pixel token would
   have to be divided by 13 at each use, which is the factor written fourteen times. A number
   also multiplies lengths that are not font sizes: the bars' height and the widths of
   decision 19. Rejected: one token per size (`--vimma-font-size-bar`, `-list`, `-hint`), because it
   moves the proportions into core, where a stylesheet change would then need a core change.
2. **The fourteen absolute sizes are multiplied where they stand; the relative ones are left
   alone.** The twelve `font-size` declarations in pixels and the two `font` shorthands become
   `calc(<today's value> * var(--vimma-font-scale, 1))`, because each `em` size already follows
   its surface and each `rem` size on Vimma's pages follows that page's root. No stylesheet is
   restructured.
3. **The default is exact.** Core emits `--vimma-font-scale: 1` for the default, and every use
   has the fallback `1`, so that a surface drawn before the token sheet loads, and every surface
   with the key unset, computes today's size: `calc(12px * 1)` is `12px` after Firefox's
   quantising (Research). Behaviour 3 is a requirement because the screenshot baselines are the
   check that nothing else moved.
4. **The bars' height follows the text.** `--vimma-statusbar-height` becomes
   `round(up, calc(20px * var(--vimma-font-scale, 1)), 1px)`, because it is the one fixed box
   around text and would cut it at larger sizes (Research). It is rounded up to a whole pixel so
   that the page area beside it starts on a pixel boundary at every size; at the default it is
   exactly 20 px. The notice and the command line already read the same property.
5. **On the start page the factor goes on `body`.** `body` gets
   `font-size: calc(1em * var(--vimma-font-scale, 1))` and the page's two `rem` font sizes become
   `em`, because the root there has no size of its own and Firefox derives it from the font
   family, a derivation a `calc()` on the root would drop (Research): with the default font the
   page would jump from its monospace default to 16 px with the key unset. With the root left
   alone, the default is unchanged for every `[theme] font`. `about.css` and `setup.css` have a
   root size in pixels and multiply it there. The start page's small-pane thresholds stay as
   they are, since a media query cannot read a token; above the default size the hint can wrap
   in a pane just over a threshold, which costs a line and hides nothing.
6. **Hint labels follow.** The page's hint labels and the agent chat's link labels are multiplied
   like the rest, because they are the text a reader has to pick out of a busy page, and they
   are chrome elements that no page can measure (Research). A label that grows covers more of
   its link; it is placed by its top left corner, so it still starts where the link starts.
7. **The value is an integer in config and a bounded decimal in the sheet.** `validate` accepts
   only an integer from 9 to 32 (`typeof v === "bigint"`, as for `[panes] main_size`).
   `resolveTheme` checks the range again and falls back to 13 with an error, because callers
   other than `parseConfig` exist, as its colour checks note. It writes the factor with at most
   four decimals. `tokensToCss` accepts `--vimma-font-scale` only as a decimal number between
   9/13 and 32/13 written that way, so that no string from a config file, and no token a caller
   made up, reaches the sheet as CSS (Security and privacy).
8. **9 to 32.** The lower bound is the smallest size Firefox's own font menus offer (Research),
   below which the hint labels, at 11/13 of the size, fall under 8 px. The upper bound is about
   two and a half times the default, where a 1280 px wide window still holds some 70 columns of
   the status bar's font (a monospace column is about 0.6 of the font's size); past it
   `layout.css.devPixelsPerPx` is the better tool, since it enlarges Firefox's surfaces as well.
   Both bounds are tested for clipping (Tests).
9. **A bad value is a config error, not a clamp.** The file is rejected as a whole and the config
   in force stays ([m5-config-load](m5-config-load.md)), because that is how every other key
   fails, and a silent clamp would leave `font_size = 90` looking accepted.
10. **config.toml is the only source, on every theme.** The key overlays the built-in palette and
    an Omarchy theme alike, as `font` and `[theme.colors]` do, because an Omarchy theme carries no
    size to follow (Research). Nothing is read from the desktop: the system's scale already
    reaches Vimma's text through the size of a CSS pixel (decision 11).
11. **CSS pixels, so it composes.** The sizes stay in `px`, and `layout.css.devPixelsPerPx`, the
    screen's scale and the desktop's text scaling multiply them as before, because they change
    what a CSS pixel is rather than any font size (Research). Vimma writes no Firefox pref for
    this. Rejected: setting `layout.css.devPixelsPerPx` or `ui.textScaleFactor` from the key,
    because both also scale web pages, which is the problem this spec removes.
12. **Page text is out of scope.** Web pages keep their sizes, because page zoom and Settings →
    Fonts already set them, per site and by default, and a page's text size is the reader's
    choice per page rather than a property of Vimma's interface.
13. **Not the `zoom` property.** Rejected, although one declaration per surface would scale text,
    padding and borders together, because it multiplies every length of the element: the
    viewport-relative widths (`calc(100vw - 4rem)`), which would push a picker past the window,
    and the pixel positions scripts give the hint labels, which would put them on the wrong
    links. It was not tried in a build.
14. **The scroll step is measured.** `ui/request-view.mjs` takes its line step from the body's
    computed line height in place of `LINE_PX = 20`, because the constant is one line of 13 px
    text and would scroll by less than a line at larger sizes.
15. **No feature flag.** The change lands in one pull request with the default unchanged, so
    `main` stays releasable without a `vimma.feature.*` pref.
16. **The font line's comment is reworded.** The annotated config and the guide describe `font`
    as "a CSS font list", which reads as if CSS could be written there. The implementation
    rewords it to "font names, separated by commas", since that is all the validator accepts.
17. **The key is `font_size`, an integer in CSS pixels, default 13.** The number is the size of
    the command line, its prompts, the pickers, the help overlay, live grep and the side panel,
    and every other surface keeps its proportion to it (behaviour 2), because the key sits beside
    `font` and reads like the font size in the terminal and editor configs Vimma's readers
    already keep, and an integer is the number type every other key uses. Its cost is that the
    number is the literal size of the 13 px surfaces only, so the guide says in plain words which
    surfaces the key affects and what each is at the default: the command line, prompts,
    pickers, help overlay, live grep and side panel 13 px; the status bar, tab line and notices
    12 px; hint labels 11 px; `about:vimma` 14 px; the setup page 15 px; and the start page,
    which takes its font's default size. Rejected: `font_scale` as an integer percent, because
    it reads like no other program's font setting; `font_scale` as a decimal factor, because it
    would be the first float in `config.toml` and needs `inf` and `nan` refused; a CSS length
    string, because it needs a unit parser and has no base for `em`.
18. **Firefox's own surfaces keep Firefox's sizes.** Settings, Add-ons and the other in-content
    pages Vimma themes are not multiplied, because they are Firefox's layout around Firefox's
    own type scale, already larger than Vimma's text, and a Firefox release can rename the root
    size token that multiplying them would override. The toolbar, menus, dialogs and sidebar set
    a system font on their own root (`font: menu`, `font: message-box`), a size a stylesheet
    cannot read to multiply, and they already follow the system's font size. The system's font
    size and `layout.css.devPixelsPerPx` remain the way to enlarge them, and following the
    in-content pages can be added later without changing the key.
19. **The widths that bound text scale with it, each capped by the window.** The `rem` and pixel
    widths of the pickers (and their columns), the help overlay and its columns, the notice, the
    find prompt and the agent chat (Research) are multiplied by the factor inside their existing
    `min()` against the window, for example
    `width: min(calc(48rem * var(--vimma-font-scale, 1)), calc(100vw - 4rem))`, because text that
    is enlarged to be read should not be cut off sooner for it, and the caps keep every surface
    inside the window. The side panel's width, which has no cap today, gets one of half the
    window, because it sits beside the page rather than over it and the page should keep at
    least as much room as the panel; at the default its 18rem is well under that cap, so it
    does not move. A cap limits only the growth above the default, so that it never moves a
    surface at the default in a narrow window: the side panel stops at half the window but
    never below its default width, the help overlay's key and action columns stop at their
    share of its row (so the description column keeps room) but never below theirs, and the
    pickers' and the overlay's height give up only what the bars grew. Padding and gaps stay as
    they are, because they are sized against the window's own font and spacing that grows with
    the text is not what makes it readable. At the default every width computes to today's
    (decision 3).
20. **No run-time command.** The size is set only in `config.toml`, because a saved edit applies
    within two seconds (behaviour 5), so trying sizes needs no command, and a second source for
    the value would need a precedence rule like the one `:theme` has. Default keys for larger
    and smaller text would be a keymap change of their own.

## Security and privacy

- **A config value reaches a stylesheet.** The value never does as text: config accepts an
  integer in a fixed range, core computes the factor, and `tokensToCss` refuses a
  `--vimma-font-scale` that is not a bounded decimal (decision 7). The implementing pull request
  extends item O7 of `docs/security/07-omarchy-hook-and-vimma-open.md` and its fuzz test
  (`any theme file and any accepted font give CSS that tokensToCss accepts`) to the font size.
- **No new writer.** Only the user's `config.toml` sets the key. No page, agent tool or control
  socket command writes it, and an Omarchy theme file cannot (decision 10).
- **Nothing a page can observe.** Web pages' text, `rem` and media queries are untouched, and the
  hint labels are chrome elements over the page, outside its DOM. The start page, `about:vimma`
  and the setup page are Vimma's own documents.
- **Bounded.** The range keeps a typo from making the interface unusable: at 32 the bars are
  50 px high and the pickers still fit the window (Tests).

## Tests

Vitest (`packages/vimma-core`):

- `config.test.ts`: `[theme] font_size accepts 9, 13 and 32`;
  `font_size 8, 33, 13.5, "14" and true are errors naming the range`;
  `font_size left out resolves to 13`; `an unknown [theme] key suggests font_size`;
  `the annotated config has a font_size line and no "CSS font list"`.
- `theme.test.ts`: `font_size 13 gives --vimma-font-scale 1`;
  `font_size 16 gives 1.2308`; `resolveTheme rejects a font_size outside 9 to 32 and uses 13`;
  `tokensToCss refuses a --vimma-font-scale that is not a bounded decimal`
  (`1; color: red`, `calc(2)`, `1e3`, `9`, `-1`, an empty string).
- `fuzz/theme.fuzz.test.ts`: the property for accepted fonts also draws accepted font sizes.

Mochitest (`tests/browser/browser_vimma_font_size.js`, new; a temporary `vimma.config.path`):

- `unset_every_surface_has_todays_computed_size`: status bar and tab line 12 px in a 20 px box,
  command line, picker, help overlay and side panel 13 px, notice 12 px, hint label 11 px,
  `about:vimma` 14 px, setup 15 px, and the start page's root as without the change.
- `font_size_16_scales_every_surface`: the same list times 16/13, to 1/60 px.
- `the_bars_height_follows_and_stays_whole`: 25 px at 16; the notice and the command line sit
  above it.
- `the_bars_text_is_not_clipped_at_9_and_32`: the text's box is inside the bar's.
- `a_picker_stays_inside_the_window_at_32`.
- `a_saved_change_applies_without_a_restart`: in two windows and on an open start page;
  removing the key restores the default.
- `the_status_bar_refits_its_columns`: fewer segments fit at 32 than at 13.
- `a_bad_value_keeps_the_size_and_shows_the_error`.
- `the_same_size_under_an_omarchy_theme`.
- `web_page_text_and_firefox_settings_keep_their_sizes`.
- `the_pickers_and_the_panel_widen_with_the_text`: wider at 16 than at 13, and inside the window
  at 32; the side panel at most half the window.

E2e (`tests/e2e`): one scenario with a fixture config of `font_size = 18`, with screenshots of
the status bar and tab line, a picker, the help overlay and hints. The pull request re-records no
existing baseline (behaviour 3). Screenshots are looked at in the Omarchy theme and in the
built-in one.

## Docs and changelog

- `docs/guide.md`: "Colours and themes" gains a paragraph on the text size. It says that the
  number is the size of the command line's text, lists the surfaces it affects with their size at
  the default (decision 17), says what does not follow it (web pages, Firefox's toolbar, menus,
  dialogs and Settings), and how it relates to `layout.css.devPixelsPerPx`, the desktop's scale and page
  zoom; the `config.toml` reference gains the `font_size` line and the reworded `font` line;
  "Features at a glance" names the text size in its Theming entry.
- `packages/vimma-core/defaults.toml`: regenerated (`npm run gen-docs`).
- `docs/security/07-omarchy-hook-and-vimma-open.md`: item O7, as above.
- Implemented specs that state the sizes get a `(Since changed: …)` note:
  [m2-statusbar-whichkey](m2-statusbar-whichkey.md) (the 20 px bar),
  [tab-line](tab-line.md) decision 19 (12 px, 20 px) and
  [m5-core-config-and-theme](m5-core-config-and-theme.md) (the `[theme]` keys and the tokens).
- `CHANGELOG.md` (from the commit):
  `feat(theme): [theme] font_size sets the size of Vimma's interface text`.

## Delivery

One pull request: the key, the token, the stylesheets, the tests and the docs. It changes no
default and no key binding. It is not a light-lane change, because it adds a config key whose
value reaches a stylesheet, so it gets a separate review.
